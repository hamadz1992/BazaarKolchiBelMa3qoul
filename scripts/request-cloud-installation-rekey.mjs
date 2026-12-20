import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { query, pool } from '../server/db.mjs';

function setEnvValue(filePath, key, value) {
  const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const line = key + '=' + value;
  const pattern = new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=.*$', 'm');
  const next = pattern.test(current)
    ? current.replace(pattern, line)
    : current.replace(/\\s*$/, '') + (current.trim() ? '\\n' : '') + line + '\\n';
  fs.writeFileSync(filePath, next, { encoding: 'utf8', mode: 0o600 });
}

async function main() {
  const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\\/+$/, '');
  if (!baseUrl) throw new Error('SUPABASE_URL غير مضبوط في ملف .env.');

  const { rows } = await query(`
    SELECT i.installation_id, i.store_id,
      COALESCE(i.owner_user_id, (SELECT u.id FROM users u WHERE u.username='admin' LIMIT 1)) AS owner_source_user_id
    FROM cloud_store_identity i
    WHERE i.singleton=true
    LIMIT 1
  `);
  const identity = rows[0];
  if (!identity?.installation_id || !identity?.store_id || !identity?.owner_source_user_id) {
    throw new Error('هوية تثبيت Windows أو معرّف المتجر أو حساب admin غير مكتمل محلياً.');
  }

  const installationSecret = crypto.randomBytes(32).toString('base64url');
  const endpoint = baseUrl + '/functions/v1/payzina-sync-relay/api/mobile/installation-rekey/request';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storeId: String(identity.store_id),
      installationId: String(identity.installation_id),
      ownerSourceUserId: String(identity.owner_source_user_id),
      installationSecret
    }),
    signal: AbortSignal.timeout(20000)
  });
  const responseText = await response.text();
  let envelope;
  try { envelope = JSON.parse(responseText || '{}'); } catch { envelope = {}; }
  if (!response.ok || !envelope?.ok || !envelope?.data?.code) {
    throw new Error(String(envelope?.error || ('فشل طلب إعادة الاعتماد (' + response.status + ').')));
  }

  const envPath = path.resolve(process.cwd(), '.env');
  setEnvValue(envPath, 'BAZAAR_CLOUD_INSTALLATION_SECRET', installationSecret);
  console.log('تم إنشاء طلب إعادة اعتماد Windows.');
  console.log('رمز الموافقة: ' + String(envelope.data.code));
  console.log('الصلاحية: 5 دقائق.');
  console.log('افتح PayZina على هاتف مالك المتجر > الإعدادات > إعادة اعتماد Windows، ثم أدخل الرمز ووافق.');
  console.log('بعد نجاح الموافقة، أوقف برنامج الكمبيوتر وأعد تشغيله ليستخدم الاعتماد الجديد.');
}

main()
  .catch(error => {
    console.error('[cloud-rekey] ' + (error?.message || String(error)));
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });
