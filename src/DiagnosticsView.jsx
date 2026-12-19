import React from 'react';
import { X } from 'lucide-react';
import DiagnosticsPanel from './DiagnosticsPanel.jsx';

export default function DiagnosticsView({ onClose = () => {} }) {
  return <div className="diagnosticsModalOverlay" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="diagnosticsModal" role="dialog" aria-modal="true" aria-labelledby="diagnosticsModalTitle" dir="rtl">
      <header className="diagnosticsModalHeader">
        <div>
          <h2 id="diagnosticsModalTitle">فحص البرنامج</h2>
          <p>نتائج فحص حالة البرنامج ومكوناته.</p>
        </div>
        <button type="button" className="diagnosticsModalClose" onClick={onClose} aria-label="إغلاق"><X size={20}/></button>
      </header>
      <DiagnosticsPanel />
    </section>
  </div>;
}
