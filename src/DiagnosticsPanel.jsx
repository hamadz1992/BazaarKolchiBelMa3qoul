import React, { useEffect, useState } from 'react';
import { api, apiEnabled } from './api-client.js';

const LABELS = { ok: 'سليم', warning: 'تحذير', error: 'خطأ' };

export default function DiagnosticsPanel() {
  const [checks, setChecks] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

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

  useEffect(() => { run(); }, []);

  return (
    <section className="settingsDiagnostics">
      <div className="settingsDiagnosticsHead">
        <strong>فحص البرنامج</strong>
        <button type="button" onClick={run} disabled={running || !apiEnabled()}>
          {running ? 'جاري الفحص...' : 'ابدأ الفحص'}
        </button>
      </div>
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
