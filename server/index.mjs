import http from 'node:http';import https from 'node:https';import fs from 'node:fs';import path from 'node:path';import dgram from 'node:dgram';import {URL} from 'node:url';import 'dotenv/config';import {query,withTransaction,pool} from './db.mjs';import {sendJson,sendError,publicError,readJson,routeMatch,ensureRequestId,runWithRequestContext} from './http.mjs';import {listProducts,getProduct,createProduct,updateProduct,deleteProduct,applySuggestedPrice} from './products.mjs';import {listCustomers,createCustomer,updateCustomer,setCustomerActive,listDebtors,customerDetails,addCustomerPayment,updateCustomerPayment,deleteCustomerPayment} from './customers.mjs';import {createSale,cancelSale,listSales,updateSale} from './sales.mjs';import {createReturn, listReturnableProducts, createProductReturn} from './returns.mjs';import {listMovements,adjustStock,listStocktake} from './inventory.mjs';import {listExpenses,createExpense,deleteExpense} from './expenses.mjs';
import { discoveryInfo } from './discovery.mjs';
import {listSuppliers,createSupplier,addSupplierDebt,addSupplierPayment,supplierLedger,supplierDebtSummary} from './suppliers.mjs';import {dashboard,topProducts,dailySales,expenseSummary,debtorSummary,stagnantProducts} from './reports.mjs';import {ensureAdmin,login,requireAuth,requirePermission,logout,getUserPermissions,changePassword} from './auth.mjs';import {listUsers,upsertUser,setUserRoles,setRolePermissions} from './users.mjs';import {importXlsx, previewXlsx} from './excel.mjs';import {getSettings,saveStoreSettings,saveZakatSettings} from './settings.mjs';import {getZakatOverview} from './zakat.mjs';import {getBackupInfo,createBackup,restoreBackup,verifyBackupRestore,getBackupSchedule,saveBackupSchedule,startBackupScheduler,stopBackupScheduler} from './backup.mjs';import {listCategories,createCategory,updateCategory,deleteCategory,listUnits,createUnit,updateUnit,deleteUnit} from './catalog.mjs';import {listFavorites,toggleFavorite} from './favorites.mjs';import {applySyncOperation,SYNC_PERMISSIONS,SUPPORTED_SYNC_TYPES} from './sync.mjs';
import {getMobileChanges,getAppliedMobileOperationIds} from './mobile-sync.mjs';
import {syncCloudAccounts,syncCloudEventsFromRelay,syncCloudStoreSnapshot,listCloudDevices,listCloudPairingUsers,decideCloudDevice,createCloudPairing,requestCloudInstallationRekey,processMobileBackupRequests,processCloudPasswordResetRequests} from './cloud-account-sync.mjs';
import {sendSalePush} from './firebase-notifications.mjs';
import {runDiagnostics} from './diagnostics.mjs';
import {startWatchdog} from './watchdog.mjs';
const port=Number(process.env.PORT||8787);
const host=String(process.env.HOST||'127.0.0.1').trim()||'127.0.0.1';
const tlsKeyFile=String(process.env.TLS_KEY_FILE||'').trim();
const tlsCertFile=String(process.env.TLS_CERT_FILE||'').trim();
const tlsEnabled=Boolean(tlsKeyFile&&tlsCertFile);
if((tlsKeyFile&&!tlsCertFile)||(!tlsKeyFile&&tlsCertFile)){
  throw new Error('يجب تحديد TLS_KEY_FILE وTLS_CERT_FILE معًا.');
}
const isLoopbackHost = value => {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized === 'localhost' || normalized === '::1' ||
    normalized === '127.0.0.1' || normalized.startsWith('127.');
};
if (!isLoopbackHost(host) && !tlsEnabled) {
  throw new Error('تشغيل API على الشبكة المحلية يتطلب TLS_KEY_FILE وTLS_CERT_FILE. استخدم HOST=127.0.0.1 للوضع المحلي.');
}
const corsOrigins = new Set(String(process.env.CORS_ORIGIN || 'http://127.0.0.1:5173,http://localhost:5173')
  .split(',').map(x => x.trim()).filter(Boolean));
function isAllowedCorsOrigin(origin){
  if (!origin) return false;
  // Android WebViewAssetLoader origin is explicitly supported.
  if (origin === 'https://appassets.androidplatform.net') return true;
  return corsOrigins.has(origin);
}
function applyCors(req,res){
  const origin = String(req.headers.origin || '');
  if (isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  }
}

const json=async req=>await readJson(req);
async function handler(req,res){ensureRequestId(req);return runWithRequestContext({requestId:req.requestId},async()=>{applyCors(req,res);if(req.method==='OPTIONS')return sendJson(res,204,{});const url=new URL(req.url,`http://${req.headers.host||'localhost'}`),path=url.pathname;try{
if(req.method==='POST'&&path==='/api/sync'){
  const u=await requireAuth(req);
  const b=await json(req);
  const identityResult=await query('SELECT installation_id FROM cloud_store_identity WHERE singleton=true LIMIT 1');
  const installationId=String(identityResult.rows[0]?.installation_id||'');
  if(!installationId||String(b.accountId||'')!==String(u.id)||String(b.installationId||'')!==installationId||String(b.storeId||'')!==installationId)
    throw Object.assign(new Error('هوية العملية لا تطابق الحساب والمتجر الحاليين.'),{statusCode:403});
  const deviceId=String(b.deviceId||'').trim().slice(0,120);
  const operationId=String(b.operationId||'').trim().slice(0,160);
  const entityType=String(b.entityType||'').trim();
  if(!SUPPORTED_SYNC_TYPES.includes(entityType))throw Object.assign(new Error('ظ†ظˆط¹ ظ…ط²ط§ظ…ظ†ط© ط؛ظٹط± ظ…ط¯ط¹ظˆظ….'),{statusCode:400});
  const requiresPermission=SYNC_PERMISSIONS[entityType];
  const permitted=requiresPermission ? await requirePermission(req,requiresPermission) : u;
  return sendJson(res,200,await applySyncOperation({deviceId,operationId,entityType,payload:b.payload||{},userId:permitted.id}));
}

if(req.method==='POST'&&path==='/api/mobile/push-token'){
  const u=await requireAuth(req); const b=await json(req); const token=String(b.token||'').trim();
  if(token.length<40||token.length>4096)throw Object.assign(new Error('رمز إشعارات غير صالح.'),{statusCode:400});
  // Each independent Bazaar server/database is paired with exactly one active phone.
  // A transaction-scoped advisory lock prevents concurrent registrations racing.
  await withTransaction(async client=>{
    await client.query('SELECT pg_advisory_xact_lock($1)',[72490331]);
    await client.query('UPDATE mobile_push_tokens SET active=false,updated_at=now() WHERE active=true AND token<>$1',[token]);
    await client.query(`INSERT INTO mobile_push_tokens(user_id,token,platform,active,updated_at) VALUES($1,$2,'android',true,now()) ON CONFLICT(token) DO UPDATE SET user_id=EXCLUDED.user_id,active=true,updated_at=now()`,[u.id,token]);
  });
  return sendJson(res,200,{ok:true,data:{registered:true,deviceSlot:'single'}});
}
if(req.method==='GET'&&path==='/api/mobile/bootstrap'){
  const u=await requireAuth(req);
  const identityResult=await query('SELECT installation_id,store_id FROM cloud_store_identity WHERE singleton=true LIMIT 1');
  const identityRow=identityResult.rows[0];
  if(!identityRow?.installation_id)throw Object.assign(new Error('هوية تثبيت المتجر غير مهيأة.'),{statusCode:503});
  const storeIdentity={installationId:String(identityRow.installation_id),cloudStoreId:identityRow.store_id==null?null:String(identityRow.store_id)};
  const since=url.searchParams.get('since');
  const pendingDeviceId=String(url.searchParams.get('deviceId')||'').trim();
  const pendingOperationIds=[...new Set(String(url.searchParams.get('pending')||'')
    .split(',').map(value=>String(value||'').trim()).filter(value=>value&&value.length<=160))].slice(0,200);
  const permissions=await getUserPermissions(u.id);
  const can=code=>permissions.has(code);
  if(since){
    const changes=await getMobileChanges({since,can,userId:u.id,deviceId:pendingDeviceId,pendingOperationIds});
    return sendJson(res,200,{ok:true,data:{
      ...changes,storeIdentity,user:u,permissions:[...permissions]
    }});
  }
  const [
    products,customers,salesRows,debtors,expenses,favorites,returns,customerPayments,
    inventoryMovements,categories,units,settings,payments,cashSessions,cashMovements,
    suppliers,supplierDebts,supplierPayments,saleRevisions,productBarcodes
  ]=await Promise.all([
    can('products.view')?listProducts({search:'',includeInactive:true}):[],
    can('customers.view')?query('SELECT * FROM customers ORDER BY created_at,id').then(r=>r.rows):[],
    can('sales.view')?query(`SELECT s.*,COALESCE(c.name,'زبون') AS customer_name,COALESCE(c.is_default,true) AS customer_is_default
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id ORDER BY s.created_at,s.id`).then(r=>r.rows):[],
    can('reports.view')?listDebtors():[],
    can('expenses.view')?query('SELECT * FROM expenses ORDER BY created_at,id').then(r=>r.rows):[],
    listFavorites(u.id),
    can('sales.view')?query(`SELECT r.*,COALESCE((SELECT jsonb_agg(to_jsonb(ri) ORDER BY ri.id) FROM return_items ri WHERE ri.return_id=r.id),'[]'::jsonb) AS items
      FROM returns r ORDER BY r.created_at,r.id`).then(r=>r.rows):[],
    can('customers.view')?query(`SELECT cp.*,COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.sale_id) FROM customer_payment_allocations a WHERE a.customer_payment_id=cp.id),'[]'::jsonb) AS allocations
      FROM customer_payments cp ORDER BY cp.created_at,cp.id`).then(r=>r.rows):[],
    can('products.view')?query(`SELECT sm.*,p.name AS product_name,p.barcode FROM stock_movements sm
      LEFT JOIN products p ON p.id=sm.product_id ORDER BY sm.created_at,sm.id`).then(r=>r.rows):[],
    can('products.view')?query('SELECT * FROM categories ORDER BY name,id').then(r=>r.rows):[],
    can('products.view')?query('SELECT * FROM units ORDER BY name,id').then(r=>r.rows):[],
    (can('settings.view')||can('settings.manage'))?getSettings():{},
    can('sales.view')?query('SELECT * FROM payments ORDER BY created_at,id').then(r=>r.rows):[],
    can('cash.view')?query('SELECT * FROM cash_sessions ORDER BY opened_at,id').then(r=>r.rows):[],
    can('cash.view')?query('SELECT * FROM cash_movements ORDER BY created_at,id').then(r=>r.rows):[],
    can('reports.view')?query('SELECT * FROM suppliers ORDER BY created_at,id').then(r=>r.rows):[],
    can('reports.view')?query('SELECT * FROM supplier_debts ORDER BY created_at,id').then(r=>r.rows):[],
    can('reports.view')?query('SELECT * FROM supplier_payments ORDER BY created_at,id').then(r=>r.rows):[],
    can('sales.view')?query('SELECT * FROM sale_revisions ORDER BY created_at,id').then(r=>r.rows):[],
    can('products.view')?query('SELECT * FROM product_barcodes ORDER BY product_id,barcode').then(r=>r.rows):[]
  ]);
  const saleIds=salesRows.map(row=>row.id);
  const saleItems=saleIds.length
    ?await query(`SELECT id,sale_id,product_id,product_name AS name,barcode,unit_price AS price,purchase_price,quantity,line_total,item_type
      FROM sale_items WHERE sale_id=ANY($1::uuid[]) ORDER BY sale_id,id`,[saleIds]).then(r=>r.rows)
    :[];
  const itemsBySale=new Map(),paymentsBySale=new Map();
  for(const item of saleItems){const k=String(item.sale_id);if(!itemsBySale.has(k))itemsBySale.set(k,[]);itemsBySale.get(k).push(item);}
  for(const payment of payments){const k=String(payment.sale_id);if(!paymentsBySale.has(k))paymentsBySale.set(k,[]);paymentsBySale.get(k).push(payment);}
  const sales=salesRows.map(s=>({...s,items:itemsBySale.get(String(s.id))||[],payments:paymentsBySale.get(String(s.id))||[]}));
  const appliedOperationIds=await getAppliedMobileOperationIds({deviceId:pendingDeviceId,operationIds:pendingOperationIds});
  return sendJson(res,200,{ok:true,data:{
    serverTime:new Date().toISOString(),since:null,storeIdentity,products,customers,sales,debtors,expenses,favorites,
    returns,customerPayments,inventoryMovements,categories,units,settings,payments,
    cashSessions,cashMovements,suppliers,supplierDebts,supplierPayments,saleRevisions,productBarcodes,
    user:u,permissions:[...permissions],fullSyncRequired:false,appliedOperationIds
  }});
}
if(req.method==='GET'&&path==='/api/discovery'){return sendJson(res,200,{ok:true,...await discoveryInfo(query,port)});}
if(req.method==='GET'&&path==='/api/diagnostics'){await requireAuth(req);return sendJson(res,200,{ok:true,data:await runDiagnostics()});}
if(req.method==='GET'&&path==='/api/health'){await query('SELECT 1');return sendJson(res,200,{ok:true,service:'bazaar-api',database:'postgresql'});}
if(req.method==='GET'&&path==='/api/cloud/devices'){const u=await requireAuth(req);return sendJson(res,200,{ok:true,data:await listCloudDevices(u.id)});}
if(req.method==='GET'&&path==='/api/cloud/pairing/users'){const u=await requireAuth(req);return sendJson(res,200,{ok:true,data:await listCloudPairingUsers(u.id)});}
if(req.method==='POST'&&path==='/api/cloud/pairing'){const u=await requireAuth(req);const b=await json(req);return sendJson(res,200,{ok:true,data:await createCloudPairing(u.id,b)});}
if(req.method==='POST'&&path==='/api/cloud/installation-rekey'){const u=await requirePermission(req,'users.manage');return sendJson(res,200,{ok:true,data:await requestCloudInstallationRekey(u.id)});}
if(req.method==='POST'&&path==='/api/cloud/devices/decision'){const u=await requireAuth(req);const b=await json(req);return sendJson(res,200,{ok:true,data:await decideCloudDevice(u.id,b)});}
if(req.method==='POST'&&path==='/api/cloud/accounts/sync'){await requirePermission(req,'users.manage');return sendJson(res,200,{ok:true,data:await syncCloudAccounts()});}
if(req.method==='POST'&&path==='/api/cloud/snapshot/sync'){await requirePermission(req,'users.manage');return sendJson(res,200,{ok:true,data:await syncCloudStoreSnapshot()});}
if(req.method==='POST'&&path==='/api/cloud/events/sync'){await requirePermission(req,'users.manage');return sendJson(res,200,{ok:true,data:await syncCloudEventsFromRelay()});}
if(req.method==='POST'&&path==='/api/auth/login'){const b=await json(req);const clientIp=req.socket.remoteAddress || 'unknown';return sendJson(res,200,{ok:true,data:await login(b.username,b.password,clientIp)});}
if(req.method==='POST'&&path==='/api/auth/logout'){await logout(req);return sendJson(res,200,{ok:true});}
if(req.method==='POST'&&path==='/api/auth/change-password'){await requireAuth(req,{allowPasswordChange:true});const b=await json(req);return sendJson(res,200,{ok:true,data:await changePassword(req,b.currentPassword,b.newPassword)});}
if(req.method==='GET'&&path==='/api/auth/me'){return sendJson(res,200,{ok:true,data:await requireAuth(req,{allowPasswordChange:true})});}
if(req.method==='GET'&&path==='/api/products'){await requirePermission(req,'products.view');return sendJson(res,200,{ok:true,data:await listProducts({search:url.searchParams.get('search')||''})});}
let m=routeMatch(path,'/api/products/:id');if(req.method==='GET'&&m){await requirePermission(req,'products.view');const d=await getProduct(m.id);return d?sendJson(res,200,{ok:true,data:d}):sendError(res,404,'المنتج غير موجود.');}
if(req.method==='POST'&&path==='/api/products'){const u=await requirePermission(req,'products.create');return sendJson(res,201,{ok:true,data:await createProduct(await json(req),u.id)});}
if(req.method==='PUT'&&m){const u=await requirePermission(req,'products.update');return sendJson(res,200,{ok:true,data:await updateProduct(m.id,await json(req),u.id)});}
if(req.method==='DELETE'&&m){const u=await requirePermission(req,'products.delete');return sendJson(res,200,{ok:true,data:await deleteProduct(m.id,u.id)});}
if(req.method==='GET'&&path==='/api/catalog/categories'){await requireAuth(req);return sendJson(res,200,{ok:true,data:await listCategories()});}
if(req.method==='POST'&&path==='/api/catalog/categories'){await requirePermission(req,'products.create');const b=await json(req);return sendJson(res,201,{ok:true,data:await createCategory(b.name)});}
m=routeMatch(path,'/api/catalog/categories/:id');if(req.method==='PUT'&&m){await requirePermission(req,'products.update');const b=await json(req);return sendJson(res,200,{ok:true,data:await updateCategory(m.id,b.name)});}
if(req.method==='DELETE'&&m){await requirePermission(req,'products.delete');return sendJson(res,200,{ok:true,data:await deleteCategory(m.id)});}
if(req.method==='GET'&&path==='/api/catalog/units'){await requireAuth(req);return sendJson(res,200,{ok:true,data:await listUnits()});}
if(req.method==='POST'&&path==='/api/catalog/units'){await requirePermission(req,'products.create');const b=await json(req);return sendJson(res,201,{ok:true,data:await createUnit(b.name,b.symbol)});}
m=routeMatch(path,'/api/catalog/units/:id');if(req.method==='PUT'&&m){await requirePermission(req,'products.update');const b=await json(req);return sendJson(res,200,{ok:true,data:await updateUnit(m.id,b.name,b.symbol)});}
if(req.method==='DELETE'&&m){await requirePermission(req,'products.delete');return sendJson(res,200,{ok:true,data:await deleteUnit(m.id)});}
if(req.method==='GET'&&path==='/api/favorites'){const u=await requireAuth(req);return sendJson(res,200,{ok:true,data:await listFavorites(u.id)});}
if(req.method==='POST'&&path==='/api/favorites/toggle'){const u=await requirePermission(req,'products.view');const b=await json(req);return sendJson(res,200,{ok:true,data:await toggleFavorite(u.id,b.productId)});}
if(req.method==='GET'&&path==='/api/customers'){await requirePermission(req,'customers.view');return sendJson(res,200,{ok:true,data:await listCustomers(url.searchParams.get('search')||'',url.searchParams.get('status')||'active')});}
if(req.method==='POST'&&path==='/api/customers'){const u=await requirePermission(req,'customers.create');return sendJson(res,201,{ok:true,data:await createCustomer(await json(req))});}
if(req.method==='GET'&&path==='/api/customers/debts'){await requirePermission(req,'customers.view');return sendJson(res,200,{ok:true,data:await listDebtors(url.searchParams.get('includeInactive')==='true')});}
m=routeMatch(path,'/api/customers/:id');if(req.method==='GET'&&m){await requirePermission(req,'customers.view');return sendJson(res,200,{ok:true,data:await customerDetails(m.id)});}
m=routeMatch(path,'/api/customers/:id/status');if(req.method==='PATCH'&&m){const u=await requirePermission(req,'customers.update');const b=await json(req);if(typeof b.active!=='boolean')throw Object.assign(new Error('حالة العميل غير صالحة.'),{statusCode:400});return sendJson(res,200,{ok:true,data:await setCustomerActive(m.id,b.active,u.id)});}
m=routeMatch(path,'/api/customers/:id/payments');if(req.method==='POST'&&m){const u=await requirePermission(req,'customers.payment');const b=await json(req);return sendJson(res,201,{ok:true,data:await addCustomerPayment(m.id,b.amount,b.note,u.id)});} m=routeMatch(path,'/api/customers/:id/payments/:paymentId');if(req.method==='PATCH'&&m){const u=await requirePermission(req,'customers.payment');const b=await json(req);return sendJson(res,200,{ok:true,data:await updateCustomerPayment(m.id,m.paymentId,b.amount,b.note,u.id)});} m=routeMatch(path,'/api/customers/:id/payments/:paymentId');if(req.method==='DELETE'&&m){const u=await requirePermission(req,'customers.payment');return sendJson(res,200,{ok:true,data:await deleteCustomerPayment(m.id,m.paymentId,u.id)});}
m=routeMatch(path,'/api/customers/:id');if(req.method==='PUT'&&m){const u=await requirePermission(req,'customers.update');return sendJson(res,200,{ok:true,data:await updateCustomer(m.id,await json(req),u.id)});}
if(req.method==='GET'&&path==='/api/returns/eligible-products'){
  await requirePermission(req,'sales.return');
  return sendJson(res,200,{
    ok:true,
    data:await listReturnableProducts()
  });
}
if(req.method==='GET'&&path==='/api/sales'){await requirePermission(req,'sales.view');return sendJson(res,200,{ok:true,data:await listSales({limit:url.searchParams.get('limit')||100,from:url.searchParams.get('from'),to:url.searchParams.get('to'),search:url.searchParams.get('search')||''})});}
if(req.method==='POST'&&path==='/api/sales'){const u=await requirePermission(req,'sales.create');const body=await json(req);body.userId=u.id;const sale=await createSale(body);void sendSalePush({saleId:sale.id,invoiceNumber:sale.invoice_number||sale.invoiceNumber,total:sale.total}).then(result=>console.log('[FCM] Sale push result:',result)).catch(error=>console.error('[FCM] Sale push dispatch failed:',error?.message||error));return sendJson(res,201,{ok:true,data:sale});}
m=routeMatch(path,'/api/sales/:id');if(req.method==='PATCH'&&m){const u=await requirePermission(req,'sales.update');const body=await json(req);body.userId=u.id;return sendJson(res,200,{ok:true,data:await updateSale(m.id,body)});}
m=routeMatch(path,'/api/sales/:id/cancel');if(req.method==='POST'&&m){const u=await requirePermission(req,'sales.cancel');return sendJson(res,200,{ok:true,data:await cancelSale(m.id,{...(await json(req)),userId:u.id})});}
m=routeMatch(path,'/api/sales/:id/return');
if(req.method==='POST'&&path==='/api/returns/product'){
  const u=await requirePermission(req,'sales.return');
  const b=await json(req);

  return sendJson(res,201,{
    ok:true,
    data:await createProductReturn(
      b.productId,
      b.quantity,
      b.reason,
      u.id
    )
  });
}
if(req.method==='POST'&&m){const u=await requirePermission(req,'sales.return');const b=await json(req);return sendJson(res,201,{ok:true,data:await createReturn(m.id,b.items,b.reason,u.id,null,null,b.refundMethod)});}
if(req.method==='GET'&&path==='/api/inventory/stocktake'){
  await requirePermission(req,'inventory.view');
  const asOf=url.searchParams.get('asOf');
  return sendJson(res,200,{ok:true,data:await listStocktake(asOf)});
}
if(req.method==='GET'&&path==='/api/inventory/movements'){await requirePermission(req,'inventory.view');return sendJson(res,200,{ok:true,data:await listMovements(url.searchParams.get('limit'))});}
if(req.method==='GET'&&path==='/api/inventory/history'){await requirePermission(req,'inventory.view');return sendJson(res,200,{ok:true,data:await listMovements(url.searchParams.get('limit'))});}
if(req.method==='POST'&&path==='/api/inventory/adjust'){const u=await requirePermission(req,'inventory.adjust');const b=await json(req);return sendJson(res,201,{ok:true,data:await adjustStock(b.productId,b.quantity,b.type,b.note,u.id)});}
if(req.method==='POST'&&path==='/api/import/xlsx/preview'){await requirePermission(req,'products.import');const b=await json(req,16*1024*1024);if(!b.base64)throw Object.assign(new Error('ظ…ظ„ظپ Excel ظ…ظپظ‚ظˆط¯.'),{statusCode:400});const result=await previewXlsx(Buffer.from(b.base64,'base64'));return sendJson(res,200,{ok:true,data:result});}
if(req.method==='POST'&&path==='/api/import/xlsx'){const u=await requirePermission(req,'products.import');const b=await json(req,16*1024*1024);if(!b.base64)throw Object.assign(new Error('ظ…ظ„ظپ Excel ظ…ظپظ‚ظˆط¯.'),{statusCode:400});const result=await importXlsx(Buffer.from(b.base64,'base64'),u.id);return sendJson(res,200,{ok:true,data:result});}

if(req.method==='GET'&&path==='/api/suppliers'){
  await requirePermission(req,'expenses.view');
  return sendJson(res,200,{ok:true,data:await listSuppliers()});
}
if(req.method==='POST'&&path==='/api/suppliers'){
  const u=await requirePermission(req,'expenses.create');
  return sendJson(res,201,{ok:true,data:await createSupplier(await json(req),u.id)});
}
if(req.method==='GET'&&path==='/api/suppliers/summary'){
  await requirePermission(req,'expenses.view');
  return sendJson(res,200,{ok:true,data:await supplierDebtSummary()});
}
m=routeMatch(path,'/api/suppliers/:id/ledger');
if(req.method==='GET'&&m){
  await requirePermission(req,'expenses.view');
  return sendJson(res,200,{ok:true,data:await supplierLedger(m.id)});
}
m=routeMatch(path,'/api/suppliers/:id/debts');
if(req.method==='POST'&&m){
  const u=await requirePermission(req,'expenses.create');
  return sendJson(res,201,{ok:true,data:await addSupplierDebt(m.id,await json(req),u.id)});
}
m=routeMatch(path,'/api/suppliers/:id/payments');
if(req.method==='POST'&&m){
  const u=await requirePermission(req,'expenses.create');
  return sendJson(res,201,{ok:true,data:await addSupplierPayment(m.id,await json(req),u.id)});
}

if(req.method==='GET'&&path==='/api/expenses'){await requirePermission(req,'expenses.view');return sendJson(res,200,{ok:true,data:await listExpenses(url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='POST'&&path==='/api/expenses'){const u=await requirePermission(req,'expenses.create');return sendJson(res,201,{ok:true,data:await createExpense(await json(req),u.id)});}
m=routeMatch(path,'/api/expenses/:id');if(req.method==='DELETE'&&m){const u=await requirePermission(req,'expenses.delete');return sendJson(res,200,{ok:true,data:await deleteExpense(m.id,u.id)});}
if(req.method==='GET'&&path==='/api/reports/dashboard'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await dashboard(url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/top-products'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await topProducts(Number(url.searchParams.get('limit')||10),url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/daily-sales'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await dailySales(url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/expense-summary'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await expenseSummary(url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/debtors'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await debtorSummary(Number(url.searchParams.get('limit')||10))});}
if(req.method==='GET'&&path==='/api/reports/stagnant-products'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await stagnantProducts({days:url.searchParams.get('days')||undefined,limit:url.searchParams.get('limit')||50})});}
if(req.method==='GET'&&path==='/api/backup'){await requirePermission(req,'backup.manage');return sendJson(res,200,{ok:true,data:await getBackupInfo()});}
if(req.method==='POST'&&path==='/api/backup/create'){await requirePermission(req,'backup.manage');return sendJson(res,201,{ok:true,data:await createBackup()});}
if(req.method==='POST'&&path==='/api/backup/restore'){await requirePermission(req,'backup.manage');const b=await json(req);return sendJson(res,200,{ok:true,data:await restoreBackup(b.filename)});}
if(req.method==='POST'&&path==='/api/backup/verify'){await requirePermission(req,'backup.manage');const b=await json(req);return sendJson(res,200,{ok:true,data:await verifyBackupRestore(b.filename)});}
if(req.method==='GET'&&path==='/api/backup/schedule'){await requirePermission(req,'backup.manage');return sendJson(res,200,{ok:true,data:await getBackupSchedule()});}
if(req.method==='PUT'&&path==='/api/backup/schedule'){await requirePermission(req,'backup.manage');return sendJson(res,200,{ok:true,data:await saveBackupSchedule(await json(req))});}
if(req.method==='GET'&&path==='/api/zakat/overview'){
  await requireAuth(req);
  return sendJson(res,200,{ok:true,data:await getZakatOverview()});
}

if(req.method==='GET'&&path==='/api/setup/status'){
  await requireAuth(req);
  const result=await query(`
    SELECT COALESCE(NULLIF(BTRIM(i.store_name),''),NULLIF(BTRIM(s.store_name),''),'') AS store_name,
           i.registration_state
      FROM cloud_store_identity i
      LEFT JOIN store_settings s ON s.id=1
     WHERE i.singleton=true
     LIMIT 1
  `);
  const row=result.rows[0];
  if(!row)throw Object.assign(new Error('هوية المحل غير مهيأة.'),{statusCode:503});
  const storeName=String(row.store_name||'').trim();
  return sendJson(res,200,{ok:true,data:{
    needsSetup:storeName.length<2&&row.registration_state!=='registered',
    storeName
  }});
}

if(req.method==='GET'&&path==='/api/settings'){
  await requireAuth(req);
  return sendJson(res,200,{ok:true,data:await getSettings()});
}

if(req.method==='PUT'&&path==='/api/settings'){
  await requirePermission(req,'settings.manage');
  const b=await json(req);
  return sendJson(res,200,{ok:true,data:await saveStoreSettings(b)});
}

if(req.method==='PUT'&&path==='/api/settings/zakat'){
  await requirePermission(req,'settings.manage');
  return sendJson(res,200,{ok:true,data:await saveZakatSettings(await json(req))});
}

if(req.method==='PUT'&&path==='/api/settings/stagnant'){
  await requirePermission(req,'settings.manage');

  const b=await json(req);

const stagnant=
  b.stagnant&&typeof b.stagnant==='object'
    ? b.stagnant
    : b;
  const clamp=(value,min,max,def)=>{
    const n=Number(value);
    return Number.isFinite(n)
      ? Math.min(Math.max(n,min),max)
      : def;
  };

  const days=Math.round(
    clamp(stagnant.days,30,3650,30)
  );

  const minProfitPercent=clamp(
    stagnant.minProfitPercent,0,100,5
  );

  const discountFirst=clamp(
    stagnant.discountFirst,0,100,10
  );

  const discountSecond=clamp(
    stagnant.discountSecond,0,100,15
  );

  const discountThird=clamp(
    stagnant.discountThird,0,100,20
  );

  /*
   * حفظ مستقل لإعدادات المخزون الراكد.
   * إذا كان سجل store_settings موجودًا يتم تحديثه،
   * وإذا لم يكن موجودًا يتم إنشاؤه.
   */
  const result=await query(`
    INSERT INTO store_settings(
      id,
      store_name,
      phone,
      address,
      currency,
      is_open,
      stagnant_days,
      stagnant_min_profit_percent,
      stagnant_discount_first,
      stagnant_discount_second,
      stagnant_discount_third,
      updated_at
    )
    VALUES(
      1,
      '',
      '',
      '',
      'DZD',
      true,
      $1,
      $2,
      $3,
      $4,
      $5,
      now()
    )
    ON CONFLICT(id) DO UPDATE SET
      stagnant_days=EXCLUDED.stagnant_days,
      stagnant_min_profit_percent=EXCLUDED.stagnant_min_profit_percent,
      stagnant_discount_first=EXCLUDED.stagnant_discount_first,
      stagnant_discount_second=EXCLUDED.stagnant_discount_second,
      stagnant_discount_third=EXCLUDED.stagnant_discount_third,
      updated_at=now()
    RETURNING
      stagnant_days,
      stagnant_min_profit_percent,
      stagnant_discount_first,
      stagnant_discount_second,
      stagnant_discount_third
  `,[
    days,
    minProfitPercent,
    discountFirst,
    discountSecond,
    discountThird
  ]);

  if(!result.rows.length){
    throw Object.assign(
      new Error('تعذر حفظ إعدادات المخزون الراكد في قاعدة البيانات.'),
      {statusCode:500}
    );
  }

  const row=result.rows[0];

  return sendJson(res,200,{
    ok:true,
    data:{
      days:Number(row.stagnant_days),
      minProfitPercent:Number(row.stagnant_min_profit_percent),
      discountFirst:Number(row.stagnant_discount_first),
      discountSecond:Number(row.stagnant_discount_second),
      discountThird:Number(row.stagnant_discount_third)
    }
  });
}
if(req.method==='GET'&&path==='/api/permissions'){await requirePermission(req,'permissions.manage');const rows=await query(`SELECT p.code,p.description,COALESCE(array_agg(r.name) FILTER(WHERE r.id IS NOT NULL),'{}') roles FROM permissions p LEFT JOIN role_permissions rp ON rp.permission_id=p.id LEFT JOIN roles r ON r.id=rp.role_id GROUP BY p.id ORDER BY p.code`);return sendJson(res,200,{ok:true,data:rows.rows});}
m=routeMatch(path,'/api/roles/:role/permissions');if(req.method==='POST'&&m){await requirePermission(req,'permissions.manage');const b=await json(req);const result=await setRolePermissions(m.role,b.permissions||[]);void syncCloudAccounts().catch(error=>console.error('[cloud-auth] account sync failed:',error.message));return sendJson(res,200,{ok:true,data:result});}
if(req.method==='GET'&&path==='/api/users'){await requirePermission(req,'users.manage');return sendJson(res,200,{ok:true,data:await listUsers()});}
if(req.method==='POST'&&path==='/api/users'){await requirePermission(req,'users.manage');const result=await upsertUser(await json(req));void syncCloudAccounts().catch(error=>console.error('[cloud-auth] account sync failed:',error.message));return sendJson(res,201,{ok:true,data:result});}
m=routeMatch(path,'/api/users/:id/roles');if(req.method==='POST'&&m){await requirePermission(req,'permissions.manage');const result=await setUserRoles(m.id,(await json(req)).roles||[]);void syncCloudAccounts().catch(error=>console.error('[cloud-auth] account sync failed:',error.message));return sendJson(res,200,{ok:true,data:result});}
return sendError(res,404,'المسار غير موجود.');}catch(e){console.error(`[api][${req.requestId}] ${e?.stack||e}`);const pub=publicError(e);return sendError(res,pub.status,pub.message);}});}
await ensureAdmin();
void syncCloudAccounts().then(result=>{if(result?.synced!==undefined)console.log('[cloud-auth] synchronized '+result.synced+' accounts');return syncCloudEventsFromRelay();}).then(result=>{if(result?.applied)console.log('[cloud-sync] applied '+result.applied+' mobile events');return syncCloudStoreSnapshot();}).then(result=>{if(result?.synced)console.log('[cloud-sync] initial snapshot synchronized',result.counts);}).catch(error=>console.error('[cloud-auth] startup cloud sync failed:',error.message));
const server=tlsEnabled
  ? https.createServer({key:fs.readFileSync(tlsKeyFile),cert:fs.readFileSync(tlsCertFile)},handler)
  : http.createServer(handler);
// Keep HTTP shutdown predictable so in-flight requests can finish before
// PostgreSQL connections are closed. This is important during Windows
// service restarts and Electron application upgrades.
server.keepAliveTimeout=65_000;
server.headersTimeout=70_000;
server.requestTimeout=120_000;

const discoveryPort=Number(process.env.DISCOVERY_PORT||8788);
const discoverySocket=dgram.createSocket('udp4');
const discoveryPayload='BAZAAR_POS_DISCOVER_V1';
discoverySocket.on('message',async (msg,rinfo)=>{
  if(String(msg).trim()!==discoveryPayload)return;
  const body=Buffer.from(JSON.stringify(await discoveryInfo(query,port)),'utf8');
  discoverySocket.send(body,0,body.length,rinfo.port,rinfo.address);
});
discoverySocket.on('error',err=>console.error(`[api] LAN discovery error: ${err.message}`));
const discoveryHost = isLoopbackHost(host) ? '127.0.0.1' : '0.0.0.0';
discoverySocket.bind(discoveryPort,discoveryHost,()=>console.log(`[api] Bazaar discovery listening on UDP ${discoveryHost}:${discoveryPort}`));
// One loop keeps both directions current; only changes are uploaded.
const syncMonitorDirectory=path.join(process.env.LOCALAPPDATA||process.env.APPDATA||process.cwd(),'Bazaar','logs');
const syncMonitorFile=path.join(syncMonitorDirectory,'sync-monitor.jsonl');
function recordSyncMonitor(entry){
  const row={device:'computer',at:new Date().toISOString(),...entry};
  const line=JSON.stringify(row);
  console.log('[BAZAAR-SYNC-MONITOR]',line);
  try{fs.mkdirSync(syncMonitorDirectory,{recursive:true});fs.appendFileSync(syncMonitorFile,line+'\n','utf8');}
  catch(error){console.warn('[BAZAAR-SYNC-MONITOR] log_file_error:',error?.message||error);}
}
let cloudSyncBusy=false;
let lastAccountSyncAt=0;
async function runCloudSync(){
  if(cloudSyncBusy)return;
  cloudSyncBusy=true;
  const startedAt=Date.now();
  try{
    // Phone operations first, so a later failure never delays them.
    const events=await syncCloudEventsFromRelay();
    const mobileBackups=await processMobileBackupRequests();
    const passwordResets=await processCloudPasswordResetRequests();
    if(passwordResets?.processed)recordSyncMonitor({stage:'temporary_password_resets_processed',...passwordResets});
    if(mobileBackups?.processed)recordSyncMonitor({stage:'mobile_backup_requests_processed',...mobileBackups});
    if(events?.applied)recordSyncMonitor({stage:'relay_events_applied',count:Number(events.applied)||0,elapsedMs:Date.now()-startedAt});
    if(Date.now()-lastAccountSyncAt>=30*1000){await syncCloudAccounts();lastAccountSyncAt=Date.now();}
    const result=await syncCloudStoreSnapshot({skipUnchanged:true});
    if(result?.synced)recordSyncMonitor({stage:'cloud_snapshot_uploaded',kind:result.partial?'delta':'full',reason:result.reason||null,snapshotVersion:Number(result.snapshotVersion||0),hasCloudCopy:result.hasCloudCopy??null,counts:result.counts||{},elapsedMs:Date.now()-startedAt});
  }catch(error){
    recordSyncMonitor({stage:'cloud_sync_failed',elapsedMs:Date.now()-startedAt,error:String(error?.message||error).slice(0,180)});
    console.error('[cloud-sync] sync failed:',error?.message||error);
  }finally{cloudSyncBusy=false;}
}
// Every 5 seconds: apply phone operations, then send what changed on this PC.
const cloudSyncTimer=setInterval(()=>{void runCloudSync();},5*1000);
cloudSyncTimer.unref?.();
void runCloudSync();
server.listen(port,host,()=>{
  const protocol=tlsEnabled?'https':'http';
  console.log(`Bazaar API listening on ${protocol}://${host}:${port}${tlsEnabled?(isLoopbackHost(host)?' (TLS enabled)':' (LAN enabled with TLS)'):' (loopback only)'}`);
  if(isLoopbackHost(host)) console.log('[remote] Windows API is bound to loopback; Android cloud access uses Supabase directly.');
  startBackupScheduler();
  startWatchdog({port});
});
let shuttingDown=false;
async function gracefulShutdown(signal){
  if(shuttingDown)return;
  shuttingDown=true;
  console.log(`[api] shutting down (${signal})...`);
  stopBackupScheduler();
  clearInterval(cloudSyncTimer);
  try{discoverySocket.close();}catch{}
  server.close(async()=>{
    try{await pool.end();}
    catch(error){console.error('[postgres] shutdown error:',error?.message||error);}
    process.exit(0);
  });
  // Do not keep the process alive indefinitely if a client never closes.
  setTimeout(async()=>{
    try{await pool.end();}catch{}
    process.exit(1);
  },15_000).unref();
}
process.on('SIGTERM',()=>{void gracefulShutdown('SIGTERM');});
process.on('SIGINT',()=>{void gracefulShutdown('SIGINT');});
