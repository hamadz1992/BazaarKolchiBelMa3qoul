import React, { useState } from "react";
import { version as appVersion } from "../package.json";
import { LogIn, Store, ShieldCheck } from "lucide-react";
import { login } from "./api-client.js";
import "./login.css";

export default function LoginView({ onSuccess }) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const normalizePin = value => String(value || "").replace(/[^0-9]/g, "").slice(0, 6);
  const submit = async e => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    if (!/^\d{4,15}$/.test(password)) { setError("كلمة المرور يجب أن تتكون من 4 إلى 15 رقماً."); return; }
    setBusy(true); setError("");
    try { const result = await login(username.trim(), password); onSuccess?.(result.user); }
    catch (err) { setError(err?.message || "تعذر تسجيل الدخول."); }
    finally { setBusy(false); }
  };
  return <div className="loginView" dir="rtl">
    <div className="loginBackdropGlow" aria-hidden="true" />
    <form className="loginCard" onSubmit={submit}>
      <div className="loginBrand">
        <div className="loginLogo"><Store size={28}/></div>
        <span className="loginBrandCaption">نظام إدارة المتجر</span>
      </div>
      <h1>بزار كل شيء بالمعقول</h1>

      <p className="loginSubtitle">مرحبًا بك، سجّل الدخول للمتابعة</p>
      <div className="loginFields">
        <label>اسم المستخدم<input autoFocus value={username} onChange={e=>setUsername(e.target.value)} autoComplete="username" placeholder="أدخل اسم المستخدم"/></label>
        <label>كلمة المرور<input type="password" value={password} onChange={e=>setPassword(normalizePin(e.target.value))} inputMode="numeric" pattern="[0-9]{2,6}" maxLength={6} autoComplete="current-password" placeholder="أدخل كلمة المرور"/></label>
      </div>
      {error&&<div className="loginError">{error}</div>}
      <button disabled={busy} type="submit"><LogIn size={18}/>{busy?"جاري الدخول...":"تسجيل الدخول"}</button>
      <div className="loginSecureNote"><ShieldCheck size={15}/> دخول آمن إلى نظام المتجر</div>
      <div className="loginVersion">الإصدار {appVersion}</div>
    </form>
  </div>;
}
