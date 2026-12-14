import React, { useEffect, useState } from "react";
import { api, apiToken } from "./api-client.js";

// Tells the PC user which products had wrong stock when a phone sale arrived.
// Dismissal is kept in memory only: after a restart, the last day is shown again.
const SHOW_FOR_MS = 24 * 60 * 60 * 1000;
const NOTE_PREFIX = "تسوية عجز";

async function signedIn() {
  try {
    return Boolean(window.desktopAPI?.getAuthToken ? await window.desktopAPI.getAuthToken() : apiToken());
  } catch {
    return false;
  }
}

export default function StockShortageAlert() {
  const [rows, setRows] = useState([]);
  const [seen, setSeen] = useState("");

  useEffect(() => {
    let stopped = false;
    const check = async () => {
      if (!(await signedIn())) { if (!stopped) setRows([]); return; }
      try {
        const result = await api("/inventory/movements");
        const list = Array.isArray(result) ? result : result?.data || [];
        if (!stopped) setRows(list.filter(row => String(row.note || "").startsWith(NOTE_PREFIX)));
      } catch {
        // No permission or server busy: try again on the next tick.
      }
    };
    check();
    const timer = setInterval(check, 15000);
    return () => { stopped = true; clearInterval(timer); };
  }, []);

  const fresh = rows.filter(row => String(row.created_at) > seen && Date.now() - Date.parse(row.created_at) < SHOW_FOR_MS);
  if (!fresh.length) return null;
  const names = [...new Set(fresh.map(row => row.product_name))];

  const dismiss = () => {
    const latest = fresh.map(row => String(row.created_at)).sort().at(-1);
    setSeen(latest);
  };

  return (
    <div role="alert" dir="rtl" style={{ position: "fixed", bottom: 16, left: 16, zIndex: 99999, maxWidth: 360, maxHeight: "50vh", overflowY: "auto", background: "#fff4ce", color: "#3b2f00", border: "2px solid #e0a800", borderRadius: 10, padding: 14, boxShadow: "0 6px 24px rgba(0,0,0,.25)" }}>
      <strong>رصيد هذه السلع خاطئ، راجعه:</strong>
      <ul style={{ margin: "8px 0" }}>{names.map(name => <li key={name}>{name}</li>)}</ul>
      <button type="button" onClick={dismiss}>تم</button>
    </div>
  );
}
