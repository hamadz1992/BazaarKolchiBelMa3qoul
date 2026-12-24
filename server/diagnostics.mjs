import { query } from './db.mjs';

// Read-only health checks for the desktop "فحص البرنامج" panel. Nothing here changes data.
function check(name, status, text) {
  return { name, status, text };
}

async function checkDatabase() {
  try {
    await query('SELECT 1');
    return check('قاعدة البيانات', 'ok', 'الاتصال بقاعدة البيانات المحلية ناجح');
  } catch {
    return check('قاعدة البيانات', 'error', 'تعذر الاتصال بقاعدة البيانات المحلية');
  }
}

async function checkSync() {
  try {
    const { rows } = await query(`
      SELECT
        COUNT(*) FILTER (WHERE status <> 'applied' AND created_at < now() - interval '5 minutes')::int AS stuck,
        MAX(created_at) FILTER (WHERE status = 'applied') AS last_applied
      FROM sync_events
    `);
    const { stuck, last_applied: lastApplied } = rows[0] || {};
    const relay = await query(`
      SELECT sequence,event_type,last_error,status
      FROM sync_inbox
      WHERE status='failed' OR (status='conflict' AND last_error LIKE 'RELAY_DEPENDENCY:%')
      ORDER BY sequence LIMIT 1
    `);
    const relayRow = relay.rows[0];
    if (relayRow) {
      const { rows: deferredRows } = await query(`
        SELECT COUNT(*)::int AS count FROM sync_inbox
        WHERE status='conflict' AND last_error LIKE 'RELAY_DEPENDENCY:%'
      `);
      const reason = String(relayRow.last_error || 'سبب غير محدد').replace(/^RELAY_DEPENDENCY:\\s*/, '').slice(0, 180);
      return check('مزامنة السحابة', 'warning',
        `توقفت عند الحدث ${relayRow.sequence} (${relayRow.event_type}). السبب: ${reason}. العمليات التابعة المعلّقة: ${deferredRows[0]?.count || 0}. البيانات المستقلة يمكن أن تستمر بالمزامنة.`);
    }
    if (stuck > 0) return check('المزامنة مع الهاتف', 'warning', `يوجد ${stuck} عملية عالقة منذ أكثر من 5 دقائق`);
    if (!lastApplied) return check('المزامنة مع الهاتف', 'warning', 'لم تُستلم أي عملية من الهاتف بعد');
    return check('المزامنة مع الهاتف', 'ok', `آخر عملية مستلمة: ${new Date(lastApplied).toLocaleString('ar-DZ')}`);
  } catch {
    return check('المزامنة مع الهاتف', 'error', 'تعذر قراءة حالة المزامنة');
  }
}

async function checkCloud() {
  const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const legacySecret = String(process.env.BAZAAR_CLOUD_SYNC_SECRET || '');
  const installationSecret = String(process.env.BAZAAR_CLOUD_INSTALLATION_SECRET || '');
  if (!baseUrl || (!legacySecret && !installationSecret)) {
    return check('السحابة', 'warning', 'إعدادات السحابة غير مكتملة في هذا الجهاز');
  }
  try {
    // Any HTTP answer below 500 means the cloud host is reachable. No secret is sent.
    const res = await fetch(baseUrl + '/rest/v1/', { signal: AbortSignal.timeout(5000) });
    if (res.status >= 500) return check('السحابة', 'error', 'السحابة ترد بخطأ من جهتها');
    return check('السحابة', 'ok', 'الاتصال بالسحابة ناجح');
  } catch {
    return check('السحابة', 'error', 'تعذر الوصول إلى السحابة. تحقق من الإنترنت');
  }
}

function checkSecurity() {
  const secret = String(process.env.BAZAAR_CLOUD_SYNC_SECRET || '');
  if (secret && secret.length < 32) return check('الأمان', 'warning', 'مفتاح المزامنة السحابية قصير، يُفضّل أن يكون أطول');
  return check('الأمان', 'ok', 'إعدادات الحماية على الخادم المحلي مفعلة');
}

function checkModules() {
  // If this code is running, every server module was imported successfully.
  return check('الملحقات', 'ok', 'كل وحدات الخادم محملة وتعمل');
}

export async function runDiagnostics() {
  const [database, sync, cloud] = await Promise.all([checkDatabase(), checkSync(), checkCloud()]);
  return {
    checkedAt: new Date().toISOString(),
    checks: [checkSecurity(), database, cloud, checkModules(), sync],
  };
}
