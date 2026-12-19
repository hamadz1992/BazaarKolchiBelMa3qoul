import React, { useEffect, useState } from 'react';
import { api, apiEnabled } from './api-client.js';

const LABELS = { ok: 'سليم', warning: 'تحذير', error: 'خطأ' };

export default function DiagnosticsPanel() {
  const [checks, setChecks] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [rekeying, setRekeying] = useState(false);
  const [rekey, setRekey] = useState(null);
  const [rekeyError, setRekeyError] = useState('');

  const run = async () => {
    setRunning(true);
    setError('');
    try {
      const result = await api('/diagnostics', { timeoutMs: 20000 });
      const data = result?.data ?? result;
      setChecks(Array.isArray(data?.checks) ? data.checks : []);
    } catch (err) {
      setChecks(null);
      setError(err?.message || 'تعذر تشغيل الفحص. تأكد أن البرنامج يعمل');
    } finally {
      setRunning(false);
    }
  };

  const requestRekey = async () => {
    setRekeying(true);
    setRekeyError('');
    setRekey(null);
    try {
      const result = await api('/cloud/installation-rekey', { method: 'POST', timeoutMs: 20000 });
      setRekey(result?.data ?? result);
    } catch (err) {
      setRekeyError(err?.message || 'تعذر إنشاء طلب إعادة الاعتماد.');
    } finally {
      setRekeying(false);
    }
  };

  useEffect(() => { run(); }, []);

  return (
    <section className="settingsDiagnostics">
      <div className="settingsDiagnosticsHead">
        <strong>فحص البرنامج</strong>
        <button type="button" onClick={run} disabled={running || !apiEnabled()}>
          {running ? 'جاري الفحص...' : 'ابدأ الفحص'}
        </button>
      </div>
      <div className="settingsDiagnosticsHead" style={{ marginTop: 14 }}>
        <strong>اعتماد تثبيت Windows</strong>
        <button type="button" onClick={requestRekey} disabled={rekeying || !apiEnabled()}>
          {rekeying ? 'جارٍ إنشاء الرمز...' : 'طلب إعادة الاعتماد'}
        </button>
      </div>
      <p className="diagText">أنشئ رمزاً لمرة واحدة، ثم أدخله في الهاتف من الإعدادات. لا يتغير اعتماد السحابة إلا بعد موافقة هاتف مالك المتجر.</p>
      {rekeyError && <p className="diagText">{rekeyError}</p>}
      {rekey?.code && (
        <div className="settingsDiagnosticsList">
          <strong style={{ fontSize: 26, letterSpacing: 5, direction: 'ltr', display: 'block', textAlign: 'center' }}>{rekey.code}</strong>
          <p className="diagText">صالح لمدة 5 دقائق. افتح إعدادات الهاتف ثم «إعادة اعتماد Windows» وأدخل الرمز.</p>
          <button type="button" onClick={() => navigator.clipboard?.writeText(String(rekey.code))}>نسخ الرمز</button>
        </div>
      )}
      {error && <p className="diagText">{error}</p>}
      {checks && (
        <ul className="settingsDiagnosticsList">
          {checks.map(item => (
            <li key={item.name} className={`diag-${item.status}`}>
              <span className="diagBadge">{LABELS[item.status] || item.status}</span>
              <span className="diagName">{item.name}</span>
              <span className="diagText">{item.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
