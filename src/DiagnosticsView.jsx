import React from 'react';
import DiagnosticsPanel from './DiagnosticsPanel.jsx';

export default function DiagnosticsView(){
  return <div className="settingsView diagnosticsView" dir="rtl">
    <div className="settingsHeader">
      <h1>الفحص</h1>
      <p>فحص حالة البرنامج ومكوناته من مكان واحد.</p>
    </div>
    <DiagnosticsPanel />
  </div>;
}
