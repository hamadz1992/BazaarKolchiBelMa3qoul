import crypto from 'node:crypto';
import { query, withTransaction } from './db.mjs';

const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '');
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const LOGIN_BLOCK_MS = 10 * 60 * 1000;

function normalizeClientIp(value){ return String(value || 'unknown').replace(/^::ffff:/,'').slice(0,64); }

async function enforceLoginLimit(username, clientIp){
  const keyUsername=String(username||'').trim().slice(0,120);
  const ip=normalizeClientIp(clientIp);
  return withTransaction(async client=>{
    // Serialize attempts for the same username across all IPs. This closes the
    // check-then-increment race when several login requests arrive together.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`,[keyUsername]);
    const row=(await client.query(`SELECT * FROM auth_login_attempts WHERE username=$1 AND client_ip=$2 LIMIT 1`,[keyUsername,ip])).rows[0];
    const aggregate=(await client.query(`
      SELECT COALESCE(SUM(failed_count),0) AS failed_count,
             MAX(blocked_until) AS blocked_until,
             MIN(first_failed_at) AS first_failed_at
      FROM auth_login_attempts
      WHERE username=$1 AND first_failed_at > now() - interval '10 minutes'`,[keyUsername])).rows[0];
    const now=Date.now();
    if(aggregate?.blocked_until && new Date(aggregate.blocked_until).getTime()>now){
      const e=new Error('محاولات تسجيل الدخول كثيرة. حاول بعد قليل.'); e.statusCode=429; throw e;
    }
    if(Number(aggregate?.failed_count||0)>=LOGIN_MAX_FAILURES){
      const blockedUntil=new Date(now+LOGIN_BLOCK_MS);
      await client.query(`UPDATE auth_login_attempts SET blocked_until=$2,updated_at=now() WHERE username=$1`,[keyUsername,blockedUntil]);
      const e=new Error('محاولات تسجيل الدخول كثيرة. حاول بعد قليل.'); e.statusCode=429; throw e;
    }
    if(!row) return {username:keyUsername,clientIp:ip,failedCount:0,aggregateFailedCount:Number(aggregate?.failed_count||0)};
    if(now-new Date(row.first_failed_at).getTime()>LOGIN_WINDOW_MS){
      await client.query(`DELETE FROM auth_login_attempts WHERE username=$1 AND client_ip=$2`,[keyUsername,ip]);
      return {username:keyUsername,clientIp:ip,failedCount:0,aggregateFailedCount:0};
    }
    return {username:keyUsername,clientIp:ip,failedCount:Number(row.failed_count||0),aggregateFailedCount:Number(aggregate?.failed_count||0)};
  });
}

async function recordLoginFailure(username,clientIp){
  const keyUsername=String(username||'').trim().slice(0,120), ip=normalizeClientIp(clientIp);
  await withTransaction(async client=>{
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`,[keyUsername]);
    const aggregate=(await client.query(`
      SELECT COALESCE(SUM(failed_count),0) AS failed_count,
             MAX(blocked_until) AS blocked_until
      FROM auth_login_attempts
      WHERE username=$1 AND first_failed_at > now() - interval '10 minutes'`,[keyUsername])).rows[0];
    const now=Date.now();
    if(aggregate?.blocked_until && new Date(aggregate.blocked_until).getTime()>now){
      const e=new Error('محاولات تسجيل الدخول كثيرة. حاول بعد قليل.'); e.statusCode=429; throw e;
    }
    const totalBefore=Number(aggregate?.failed_count||0);
    if(totalBefore>=LOGIN_MAX_FAILURES){
      const blockedUntil=new Date(now+LOGIN_BLOCK_MS);
      await client.query(`UPDATE auth_login_attempts SET blocked_until=$2,updated_at=now() WHERE username=$1`,[keyUsername,blockedUntil]);
      const e=new Error('محاولات تسجيل الدخول كثيرة. حاول بعد قليل.'); e.statusCode=429; throw e;
    }
    const blocked=totalBefore+1>=LOGIN_MAX_FAILURES ? new Date(now+LOGIN_BLOCK_MS) : null;
    const existing=(await client.query(`SELECT first_failed_at FROM auth_login_attempts WHERE username=$1 AND client_ip=$2 FOR UPDATE`,[keyUsername,ip])).rows[0];
    if(existing && now-new Date(existing.first_failed_at).getTime()<=LOGIN_WINDOW_MS){
      await client.query(`UPDATE auth_login_attempts SET failed_count=failed_count+1,blocked_until=$3,updated_at=now() WHERE username=$1 AND client_ip=$2`,[keyUsername,ip,blocked]);
    } else {
      await client.query(`
        INSERT INTO auth_login_attempts(username,client_ip,failed_count,first_failed_at,blocked_until,updated_at)
        VALUES($1,$2,1,now(),$3,now())
        ON CONFLICT(username,client_ip) DO UPDATE SET
          failed_count=1,
          first_failed_at=now(),
          blocked_until=$3,
          updated_at=now()`,[keyUsername,ip,blocked]);
    }
    await client.query(`INSERT INTO audit_logs(action,entity_type,payload) VALUES('LOGIN_FAILED','auth',$1::jsonb)`,[JSON.stringify({username:keyUsername,client_ip:ip})]);
  });
}

async function clearLoginFailures(username){await query(`DELETE FROM auth_login_attempts WHERE username=$1`,[String(username||'').trim().slice(0,120)]);}
async function cleanupExpiredSessions(){await query(`DELETE FROM auth_sessions WHERE expires_at <= now()`);}

function validateStrongPassword(password, field = 'كلمة المرور') {
  const value = String(password || '');
  if (!/^\d{4,15}$/.test(value)) {
    const e = new Error(`${field} يجب أن تتكون من 4 إلى 15 رقماً فقط.`);
    e.statusCode = 400;
    throw e;
  }
  return value;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}
function verifyPassword(password, encoded) {
  if (!encoded || !encoded.startsWith('scrypt:')) return false;
  const [, salt, expected] = encoded.split(':');
  const actual = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(actual,'hex'), Buffer.from(expected,'hex'));
}
function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }

export async function ensureAdmin() {
  const existingAdmin = await query(`SELECT id FROM users WHERE username='admin' LIMIT 1`);
  let userId = existingAdmin.rows[0]?.id;

  if (!userId) {
    // Do not create a second administrator when this store already has an
    // active user assigned the manager role (for example, "hama").
    const existingManager = await query(`
      SELECT u.id
        FROM users u
        JOIN user_roles ur ON ur.user_id=u.id
        JOIN roles r ON r.id=ur.role_id
       WHERE u.active=true AND r.name='مدير'
       LIMIT 1
    `);
    if (existingManager.rows[0]) {
      console.log('[auth] Existing active manager found; skipping default admin bootstrap.');
      return;
    }

    validateStrongPassword(ADMIN_PASSWORD, 'ADMIN_PASSWORD');
    const created = await query(
      `INSERT INTO users(name,username,password_hash,active,password_changed_at)
       VALUES($1,$2,$3,true,now()) RETURNING id`,
      ['مدير المحل','admin',hashPassword(ADMIN_PASSWORD)]
    );
    userId = created.rows[0].id;
  }

  // ADMIN_PASSWORD is a bootstrap secret only. Existing account passwords
  // remain managed by the application and are never overwritten here.
  const adminRole = await query(`SELECT id FROM roles WHERE name='مدير' LIMIT 1`);
  if (adminRole.rows[0]) {
    await query(
      `INSERT INTO user_roles(user_id,role_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [userId,adminRole.rows[0].id]
    );
  }
}

export async function login(username,password,clientIp='unknown') {
  await cleanupExpiredSessions();
  await enforceLoginLimit(username,clientIp);
  const r=await query(`SELECT u.id,u.name,u.username,u.password_hash,u.active,COALESCE(ps.must_change_password,false) AS must_change_password,ps.temporary_password_expires_at FROM users u LEFT JOIN user_password_reset_state ps ON ps.user_id=u.id WHERE u.username=$1 LIMIT 1`,[String(username||'').trim()]);
  const u=r.rows[0];
  if(!u || !u.active || !verifyPassword(password,u.password_hash)) { await recordLoginFailure(username,clientIp); const e=new Error('اسم المستخدم أو كلمة المرور غير صحيحة.'); e.statusCode=401; throw e; }
  if(u.must_change_password && (!u.temporary_password_expires_at || new Date(u.temporary_password_expires_at).getTime()<=Date.now())) { const e=new Error('انتهت صلاحية كلمة المرور المؤقتة. اطلب إنشاء كلمة مؤقتة جديدة.'); e.statusCode=401; e.code='TEMPORARY_PASSWORD_EXPIRED'; throw e; }
  await clearLoginFailures(username);
  // Remove expired sessions opportunistically so the session table does not grow
  // indefinitely on stores that do not run a separate maintenance job.
  await query(`DELETE FROM auth_sessions WHERE expires_at <= now()`);
  const token=crypto.randomBytes(32).toString('base64url');
  const expires=new Date(Date.now()+SESSION_DAYS*86400000);
  await query(`INSERT INTO auth_sessions(user_id,token_hash,expires_at) VALUES($1,$2,$3)`,[u.id,tokenHash(token),expires]);
  await query(`UPDATE users SET last_login_at=now() WHERE id=$1`,[u.id]);
  return {token,expiresAt:expires.toISOString(),user:{id:u.id,name:u.name,username:u.username,mustChangePassword:u.must_change_password===true}};
}
export async function authenticate(req) {
  const h=req.headers.authorization||'';
  if(!h.startsWith('Bearer ')) return null;
  const token=h.slice(7).trim(); if(!token) return null;
  const r=await query(`SELECT u.id,u.name,u.username,u.active,COALESCE(ps.must_change_password,false) AS must_change_password,ps.temporary_password_expires_at,s.id AS session_id FROM auth_sessions s JOIN users u ON u.id=s.user_id LEFT JOIN user_password_reset_state ps ON ps.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active=true`,[tokenHash(token)]);
  if(!r.rows[0]) return null;
  await query(`UPDATE auth_sessions SET last_seen_at=now() WHERE id=$1`,[r.rows[0].session_id]);
  return r.rows[0];
}
export async function requireAuth(req,{allowPasswordChange=false}={}) { const u=await authenticate(req); if(!u){const e=new Error('يجب تسجيل الدخول.');e.statusCode=401;throw e;} if(u.must_change_password&&(!u.temporary_password_expires_at||new Date(u.temporary_password_expires_at).getTime()<=Date.now())){const e=new Error('انتهت صلاحية كلمة المرور المؤقتة. اطلب إنشاء كلمة مؤقتة جديدة.');e.statusCode=401;e.code='TEMPORARY_PASSWORD_EXPIRED';throw e;} if(u.must_change_password&&!allowPasswordChange){const e=new Error('يجب تغيير كلمة المرور المؤقتة قبل استخدام البرنامج.');e.statusCode=428;e.code='PASSWORD_CHANGE_REQUIRED';throw e;} return u; }
export async function changePassword(req, currentPassword, newPassword) {
  const user = await requireAuth(req,{allowPasswordChange:true});
  const current = String(currentPassword || "");
  const next = validateStrongPassword(newPassword,"كلمة المرور الجديدة");
  const row = await query('SELECT password_hash FROM users WHERE id=$1 AND active=true',[user.id]);
  if (!row.rows[0] || !verifyPassword(current,row.rows[0].password_hash)) {
    const error = new Error('كلمة المرور الحالية غير صحيحة.'); error.statusCode=401; throw error;
  }
  if (verifyPassword(next,row.rows[0].password_hash)) {
    const error = new Error('اختر كلمة مرور جديدة مختلفة عن الحالية.'); error.statusCode=400; throw error;
  }
  await withTransaction(async client => {
    await client.query('UPDATE users SET password_hash=$2,password_changed_at=now() WHERE id=$1',[user.id,hashPassword(next)]);
    await client.query(`INSERT INTO user_password_reset_state(user_id,must_change_password,temporary_password_expires_at,updated_at) VALUES($1,false,NULL,now()) ON CONFLICT(user_id) DO UPDATE SET must_change_password=false,temporary_password_expires_at=NULL,updated_at=now()`,[user.id]);
    await client.query('DELETE FROM auth_sessions WHERE user_id=$1 AND id<>$2',[user.id,user.session_id]);
  });
  return {changed:true};
}

export async function requirePermission(req, code) {
  const u=await requireAuth(req);
  const r=await query(`SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id=$1 AND p.code=$2 LIMIT 1`,[u.id,code]);
  if(!r.rowCount){const e=new Error('ليس لديك صلاحية لتنفيذ هذه العملية.');e.statusCode=403;throw e;}
  return u;
}
export async function getUserPermissions(userId) {
  const r=await query(`SELECT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id=$1`,[userId]);
  return new Set(r.rows.map(row => row.code));
}
export async function logout(req){const h=req.headers.authorization||'';if(h.startsWith('Bearer ')) await query(`DELETE FROM auth_sessions WHERE token_hash=$1`,[tokenHash(h.slice(7).trim())]);}
export { hashPassword, validateStrongPassword };
