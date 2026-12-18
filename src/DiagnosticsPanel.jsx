import React, { useState } from 'react';
import { apiEnabled, apiToken } from './api-client.js';

const API_BASE = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787/api').replace(/\/$/, '');

async function checkApi() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${API_BASE}/health`, { signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return { status: 'error', text: 'الخدمة المحلية لم تعطِ رد سليم' };
    return { status: 'ok', text: 'الخدمة المحلية تستجيب' };
  } catch {
    return { status: 'error', text: 'الخدمة المحلية لا تستجيب. أعد تشغيل البرنامج' };
  } finally {
    clearTimeout(timer);
  }
}

function checkSecurity() {
  if (!apiEnabled()) return { status: 'warning', text: 'وضع الخادم غير مفعل، ولا توجد حماية بتسجيل الدخول' };
  if (!apiToken()) return { status: 'warning', text: 'لا يوجد رمز دخول محفوظ، سجّل الدخول من جديد' };
  return { status: 'ok', text: 'تسجيل الدخول مفعل ورمز الجلسة موجود' };
}

const LABELS = { ok: 'سليم', warning: 'تحذير', error: 'خطأ', pending: 'غير مفحوص بعد' };

export default function DiagnosticsPanel() {
  const [results, setResults] = useState(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    const api = await checkApi();
    setResults([
      { name: 'الأمان', ...checkSecurity() },
      { name: 'قاعدة البيانات والخدمة المحلية', ...api },
      { name: 'السحابة', status: 'pending', text: 'لم يُفحص بعد' },
      { name: 'تشغيل الملحقات', status: 'pending', text: 'لم يُفحص بعد' },
      { name: 'المزامنة مع الهاتف', status: 'pending', text: 'لم يُفحص بعد' },
    ]);
    setRunning(false);
  };

  return (
    <section className="settingsDiagnostics">
      <div className="settingsDiagnosticsHead">
        <strong>فحص البرنامج</strong>
        <button type="button" onClick={run} disabled={running}>{running ? 'جاري الفحص...' : 'ابدأ الفحص'}</button>
      </div>
      {results && (
        <ul className="settingsDiagnosticsList">
          {results.map(item => (
            <li key={item.name} className={`diag-${item.status}`}>
              <span className="diagBadge">{LABELS[item.status]}</span>
              <span className="diagName">{item.name}</span>
              <span className="diagText">{item.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
