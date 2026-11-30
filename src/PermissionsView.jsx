import React,{useEffect,useMemo,useState} from 'react';
import {ShieldCheck,Save,Check} from 'lucide-react';
import './permissions.css';
import {api} from './api-client.js';

const roles=['مدير','موظف','بائع'];

export default function PermissionsView(){
  const[role,setRole]=useState('مدير');
  const[permissions,setPermissions]=useState([]);
  const[saved,setSaved]=useState({});
  const[msg,setMsg]=useState('');
  const[loading,setLoading]=useState(true);

  useEffect(()=>{
    let alive=true;
    setLoading(true);
    api('/permissions')
      .then(rows=>{
        if(!alive)return;
        const normalized=Array.isArray(rows)?rows:[];
        const x={};
        for(const r of roles)x[r]={};
        for(const p of normalized){
          for(const r of p.roles||[])x[r][p.code]=true;
        }
        setPermissions(normalized);
        setSaved(x);
      })
      .catch(e=>setMsg(e?.message||'تعذر تحميل الصلاحيات من PostgreSQL'))
      .finally(()=>{if(alive)setLoading(false)});
    return()=>{alive=false};
  },[]);

  const current=saved[role]||{};
  const enabledCount=useMemo(()=>permissions.filter(p=>current[p.code]).length,[permissions,current]);

  const toggle=k=>setSaved(v=>({...v,[role]:{...(v[role]||{}),[k]:!current[k]}}));

  const save=async()=>{
    try{
      const codes=Object.entries(current).filter(([,v])=>v).map(([k])=>k);
      await api(`/roles/${encodeURIComponent(role)}/permissions`,{method:'POST',body:JSON.stringify({permissions:codes})});
      setMsg('تم حفظ الصلاحيات');
    }catch(err){setMsg(err?.message||'تعذر حفظ الصلاحيات')}
  };

  return <div className="permissionsView">
    <div className="permissionsHeader">
      <div><h1><ShieldCheck/> الصلاحيات</h1><p>تُقرأ قائمة الصلاحيات مباشرة من PostgreSQL حتى تتطابق الواجهة مع الـAPI.</p></div>
      <button onClick={save} disabled={loading}><Save size={18}/> حفظ الصلاحيات</button>
    </div>
    <div className="roleTabs">{roles.map(r=><button key={r} className={role===r?'active':''} onClick={()=>setRole(r)}>{r}</button>)}</div>
    <section className="permissionsCard">
      <div className="permissionsCardHead"><div><h2>صلاحيات دور: {role}</h2><p>فعّل أو عطّل كل عملية متاحة في النظام.</p></div><span>{enabledCount} / {permissions.length} صلاحية</span></div>
      {loading?<div className="permissionRows"><p style={{padding:20}}>جاري تحميل الصلاحيات…</p></div>:<div className="permissionRows">
        {permissions.map(p=><label className="permissionRow" key={p.code}>
          <div><strong>{p.description||p.code}</strong><small>{p.code} · {current[p.code]?'مسموح':'ممنوع'}</small></div>
          <button type="button" aria-label={`تبديل ${p.code}`} className={current[p.code]?'switch on':'switch'} onClick={()=>toggle(p.code)}><i>{current[p.code]&&<Check size={13}/>}</i></button>
        </label>)}
        {!permissions.length&&<p style={{padding:20}}>لا توجد صلاحيات مسجلة في قاعدة البيانات.</p>}
      </div>}
    </section>
    {msg&&<div style={{marginTop:10}}>{msg}</div>}
  </div>
}
