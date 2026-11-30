import { query, withTransaction } from './db.mjs';

export async function listSuppliers(){
  const r=await query(`
    SELECT s.id,s.name,s.phone,s.active,s.created_at,
      COALESCE(d.total_debt,0)::numeric AS total_debt,
      COALESCE(p.total_paid,0)::numeric AS total_paid,
      GREATEST(COALESCE(d.total_debt,0)-COALESCE(p.total_paid,0),0)::numeric AS balance
    FROM suppliers s
    LEFT JOIN (SELECT supplier_id,SUM(amount) total_debt FROM supplier_debts WHERE status='active' GROUP BY supplier_id) d ON d.supplier_id=s.id
    LEFT JOIN (SELECT supplier_id,SUM(amount) total_paid FROM supplier_payments WHERE status='active' GROUP BY supplier_id) p ON p.supplier_id=s.id
    WHERE s.active=true ORDER BY s.name
  `);
  return r.rows;
}
export async function createSupplier(data,userId){
  const name=String(data.name||'').trim();
  const phone=String(data.phone||'').trim();
  if(!name) throw Object.assign(new Error('اسم المورد مطلوب.'),{statusCode:400});
  const r=await query(`INSERT INTO suppliers(name,phone,created_by) VALUES($1,$2,$3) RETURNING *`,[name,phone||null,userId||null]);
  return r.rows[0];
}
export async function addSupplierDebt(id,data,userId){
  const amount=Number(data.amount||0);
  if(!Number.isFinite(amount)||amount<=0) throw Object.assign(new Error('مبلغ الدين غير صالح.'),{statusCode:400});
  return withTransaction(async c=>{
    const s=(await c.query(`SELECT id FROM suppliers WHERE id=$1 AND active=true FOR UPDATE`,[id])).rows[0];
    if(!s) throw Object.assign(new Error('المورد غير موجود.'),{statusCode:404});
    const r=await c.query(`INSERT INTO supplier_debts(supplier_id,amount,note,user_id) VALUES($1,$2,$3,$4) RETURNING *`,[id,amount,String(data.note||'').trim()||null,userId||null]);
    return r.rows[0];
  });
}
export async function addSupplierPayment(id,data,userId){
  const amount=Number(data.amount||0);
  if(!Number.isFinite(amount)||amount<=0) throw Object.assign(new Error('مبلغ الدفعة غير صالح.'),{statusCode:400});
  return withTransaction(async c=>{
    const supplier=(await c.query(`SELECT id FROM suppliers WHERE id=$1 AND active=true FOR UPDATE`,[id])).rows[0];
    if(!supplier) throw Object.assign(new Error('المورد غير موجود.'),{statusCode:404});
    const sums=(await c.query(`
      SELECT COALESCE((SELECT SUM(amount) FROM supplier_debts WHERE supplier_id=$1 AND status='active'),0) debt,
             COALESCE((SELECT SUM(amount) FROM supplier_payments WHERE supplier_id=$1 AND status='active'),0) paid
    `,[id])).rows[0];
    const balance=Number(sums.debt)-Number(sums.paid);
    if(amount>balance+0.0001) throw Object.assign(new Error('قيمة الدفعة أكبر من الدين المتبقي.'),{statusCode:400});
    const r=await c.query(`INSERT INTO supplier_payments(supplier_id,amount,note,user_id) VALUES($1,$2,$3,$4) RETURNING *`,[id,amount,String(data.note||'').trim()||null,userId||null]);
    return r.rows[0];
  });
}
export async function supplierLedger(id){
  const supplier=(await query(`SELECT id,name,phone FROM suppliers WHERE id=$1 AND active=true`,[id])).rows[0];
  if(!supplier) throw Object.assign(new Error('المورد غير موجود.'),{statusCode:404});
  const entries=(await query(`
    SELECT id,'debt'::text AS type,amount,note,created_at FROM supplier_debts WHERE supplier_id=$1 AND status='active'
    UNION ALL
    SELECT id,'payment'::text AS type,amount,note,created_at FROM supplier_payments WHERE supplier_id=$1 AND status='active'
    ORDER BY created_at,id
  `,[id])).rows;
  const totalDebt=entries.filter(x=>x.type==='debt').reduce((s,x)=>s+Number(x.amount),0);
  const totalPaid=entries.filter(x=>x.type==='payment').reduce((s,x)=>s+Number(x.amount),0);
  return {supplier,entries,totalDebt,totalPaid,balance:Math.max(0,totalDebt-totalPaid)};
}
export async function supplierDebtSummary(){
  const r=await query(`
    SELECT COUNT(*) FILTER(WHERE balance>0)::int AS suppliers_count,
           COALESCE(SUM(balance),0)::numeric AS total_debt
    FROM (
      SELECT s.id,GREATEST(
        COALESCE((SELECT SUM(d.amount) FROM supplier_debts d WHERE d.supplier_id=s.id AND d.status='active'),0)
        -COALESCE((SELECT SUM(p.amount) FROM supplier_payments p WHERE p.supplier_id=s.id AND p.status='active'),0),0
      ) balance FROM suppliers s WHERE s.active=true
    ) x
  `);
  const row=r.rows[0]||{};
  return {suppliersCount:Number(row.suppliers_count||0),totalDebt:Number(row.total_debt||0)};
}
