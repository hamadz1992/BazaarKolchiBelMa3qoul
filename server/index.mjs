import http from 'node:http';import https from 'node:https';import fs from 'node:fs';import dgram from 'node:dgram';import {URL} from 'node:url';import 'dotenv/config';import {query,withTransaction,pool} from './db.mjs';import {sendJson,sendError,readJson,routeMatch,ensureRequestId,runWithRequestContext} from './http.mjs';import {listProducts,getProduct,createProduct,updateProduct,deleteProduct,applySuggestedPrice} from './products.mjs';import {listCustomers,createCustomer,updateCustomer,setCustomerActive,listDebtors,customerDetails,addCustomerPayment,updateCustomerPayment,deleteCustomerPayment} from './customers.mjs';import {createSale,cancelSale,listSales,updateSale} from './sales.mjs';import {createReturn, listReturnableProducts, createProductReturn} from './returns.mjs';import {listMovements,adjustStock,listStocktake} from './inventory.mjs';import {listExpenses,createExpense,deleteExpense} from './expenses.mjs';
import {listSuppliers,createSupplier,addSupplierDebt,addSupplierPayment,supplierLedger,supplierDebtSummary} from './suppliers.mjs';import {dashboard,topProducts,dailySales,expenseSummary,debtorSummary,stagnantProducts} from './reports.mjs';import {ensureAdmin,login,requireAuth,requirePermission,logout,getUserPermissions} from './auth.mjs';import {listUsers,upsertUser,setUserRoles,setRolePermissions} from './users.mjs';import {importXlsx, previewXlsx} from './excel.mjs';import {getSettings,saveStoreSettings,saveZakatSettings} from './settings.mjs';import {getZakatOverview} from './zakat.mjs';import {getBackupInfo,createBackup,restoreBackup,getBackupSchedule,saveBackupSchedule,startBackupScheduler,stopBackupScheduler} from './backup.mjs';import {listCategories,createCategory,updateCategory,deleteCategory,listUnits,createUnit,updateUnit,deleteUnit} from './catalog.mjs';import {listFavorites,toggleFavorite} from './favorites.mjs';import {applySyncOperation,SYNC_PERMISSIONS,SUPPORTED_SYNC_TYPES} from './sync.mjs';
import {getMobileChanges} from './mobile-sync.mjs';
import {sendSalePush} from './firebase-notifications.mjs';
import { createLocalSyncContext } from './sync-identity.mjs';
import { startSupabaseSyncWorker, stopSupabaseSyncWorker, createCoordinatedMobileBootstrapSnapshot } from './supabase-sync-worker.mjs';
import { createMobileRelayToken } from './mobile-relay-token.mjs';
const port=Number(process.env.PORT||8787);
const host=String(process.env.HOST||'0.0.0.0').trim()||'0.0.0.0';
const tlsKeyFile=String(process.env.TLS_KEY_FILE||'').trim();
const tlsCertFile=String(process.env.TLS_CERT_FILE||'').trim();
const tlsEnabled=Boolean(tlsKeyFile&&tlsCertFile);
if((tlsKeyFile&&!tlsCertFile)||(!tlsKeyFile&&tlsCertFile)){
  throw new Error('يجب تحديد TLS_KEY_FILE وTLS_CERT_FILE معًا.');
}
const publicBaseUrl=String(process.env.PUBLIC_BASE_URL||'').trim().replace(/\/$/,'');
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
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  }
}

const json=async req=>await readJson(req);

async function localSyncContext(req, body = {}) {
  const operationId =
    String(
      body.operationId ||
      req.headers['idempotency-key'] ||
      ''
    ).trim();

  return createLocalSyncContext(operationId || null);
}

async function handler(req,res){ensureRequestId(req);return runWithRequestContext({requestId:req.requestId},async()=>{applyCors(req,res);if(req.method==='OPTIONS')return sendJson(res,204,{});const url=new URL(req.url,`http://${req.headers.host||'localhost'}`),path=url.pathname;try{
if(req.method==='GET'&&path==='/api/sync/inbox'){
  await requireAuth(req);
  const result=await query(`
    SELECT status,COUNT(*)::integer AS count,
           MIN(received_at) AS oldest_received_at
    FROM sync_inbox
    GROUP BY status
    ORDER BY status
  `);
  return sendJson(res,200,{ok:true,data:{inbox:result.rows}});
}
if(req.method==='POST'&&path==='/api/sync'){
  const u=await requireAuth(req);
  const b=await json(req);
  const deviceId=String(b.deviceId||'').trim().slice(0,120);
  const operationId=String(b.operationId||'').trim().slice(0,160);
  const entityType=String(b.entityType||'').trim();
  if(!SUPPORTED_SYNC_TYPES.includes(entityType))throw Object.assign(new Error('ظ†ظˆط¹ ظ…ط²ط§ظ…ظ†ط© ط؛ظٹط± ظ…ط¯ط¹ظˆظ….'),{statusCode:400});
  const requiresPermission=SYNC_PERMISSIONS[entityType];
  const permitted=requiresPermission ? await requirePermission(req,requiresPermission) : u;
  return sendJson(res,200,await applySyncOperation({deviceId,operationId,entityType,payload:b.payload||{},userId:permitted.id}));
}


if(req.method==='POST'&&path==='/api/mobile/push-token'){
  const u=await requireAuth(req);
  const b=await json(req);
  const token=String(b.token||'').trim();

  if(token.length<40||token.length>4096){
    throw Object.assign(
      new Error('رمز إشعارات غير صالح.'),
      {statusCode:400}
    );
  }

  await query(
    `INSERT INTO mobile_push_tokens(
      user_id,
      token,
      platform,
      active,
      updated_at
    )
    VALUES($1,$2,'android',true,now())
    ON CONFLICT(token)
    DO UPDATE SET
      user_id=EXCLUDED.user_id,
      platform=EXCLUDED.platform,
      active=true,
      updated_at=now()`,
    [u.id,token]
  );

  return sendJson(res,200,{
    ok:true,
    data:{
      registered:true,
      deviceSlot:'multi'
    }
  });
}

if(req.method==='POST'&&path==='/api/mobile/relay-token'){
  const u=await requireAuth(req);
  const body=await json(req);
  const deviceId=String(body.deviceId||'').trim();
  if(!/^[A-Za-z0-9._:-]{8,120}$/.test(deviceId)){
    throw Object.assign(new Error('معرّف الجهاز غير صالح.'),{statusCode:400});
  }
  const identity=await query(
    'SELECT store_id FROM store_sync_identity WHERE singleton=TRUE LIMIT 1'
  );
  const storeId=identity.rows[0]?.store_id;
  if(!storeId){
    throw Object.assign(new Error('هوية المتجر غير مهيأة للمزامنة.'),{statusCode:503});
  }
  const permissions=await getUserPermissions(u.id);
  const issued=createMobileRelayToken({
    userId:u.id,
    storeId,
    deviceId,
    permissions:[...permissions]
  });
  const supabaseUrl=String(process.env.SUPABASE_URL||'').trim().replace(/\/$/,'');
  const serviceKey=String(process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim();
  if(!supabaseUrl.startsWith('https://')||!serviceKey){
    throw Object.assign(new Error('خدمة المزامنة السحابية غير مهيأة.'),{statusCode:503});
  }
  const registration=await fetch(`${supabaseUrl}/rest/v1/mobile_relay_devices?on_conflict=store_id,device_id`,{
    method:'POST',
    headers:{
      apikey:serviceKey,
      Authorization:`Bearer ${serviceKey}`,
      'Content-Type':'application/json',
      Prefer:'resolution=merge-duplicates,return=minimal'
    },
    body:JSON.stringify({
      store_id:storeId,
      device_id:deviceId,
      user_id:u.id,
      permissions:[...permissions],
      refresh_token_hash:issued.refreshTokenHash,
      previous_refresh_token_hash:null,
      previous_refresh_valid_until:null,
      refresh_expires_at:issued.refreshExpiresAt,
      revoked_at:null
    }),
    signal:AbortSignal.timeout(12000)
  });
  if(!registration.ok){
    const detail=(await registration.text()).slice(0,300);
    console.error('[mobile-relay] device credential registration failed:',registration.status,detail);
    throw Object.assign(new Error('تعذر تسجيل بيانات اعتماد الجهاز في خدمة المزامنة.'),{statusCode:503});
  }
  const relayUrl=`${supabaseUrl}/functions/v1/mobile-sync-relay`;
  return sendJson(res,200,{ok:true,data:{
    token:issued.token,
    expiresAt:issued.expiresAt,
    refreshToken:issued.refreshToken,
    storeId,
    deviceId,
    relayUrl
  }});
}

if(req.method==='GET'&&path==='/api/mobile/bootstrap'){
  const u=await requireAuth(req);
  const since=url.searchParams.get('since');
  const limit=Math.min(Math.max(Number(url.searchParams.get('limit')||500),50),2000);
  const permissions=await getUserPermissions(u.id);
  const can=code=>permissions.has(code);
  if(since){
    const changes=await getMobileChanges({since,limit,can});
    const favorites=await listFavorites(u.id);
    return sendJson(res,200,{ok:true,data:{...changes,favorites,user:u,permissions:[...permissions]}});
  }
  const snapshot=await createCoordinatedMobileBootstrapSnapshot({can});
  const favorites=await listFavorites(u.id);
  return sendJson(res,200,{ok:true,data:{...snapshot,favorites,user:u,permissions:[...permissions]}});
}
if(req.method==='GET'&&path==='/api/discovery'){return sendJson(res,200,{ok:true,service:'bazaar-pos',name:'بازار كل شيء بالمعقول',port,version:'1'});}
if(req.method==='GET'&&path==='/api/health'){await query('SELECT 1');return sendJson(res,200,{ok:true,service:'bazaar-api',database:'postgresql'});}
if(req.method==='POST'&&path==='/api/auth/login'){const b=await json(req);const clientIp=req.socket.remoteAddress || 'unknown';return sendJson(res,200,{ok:true,data:await login(b.username,b.password,clientIp)});}
if(req.method==='POST'&&path==='/api/auth/logout'){await logout(req);return sendJson(res,200,{ok:true});}
if(req.method==='GET'&&path==='/api/auth/me'){return sendJson(res,200,{ok:true,data:await requireAuth(req)});}
if(req.method==='GET'&&path==='/api/products'){await requirePermission(req,'products.view');return sendJson(res,200,{ok:true,data:await listProducts({search:url.searchParams.get('search')||''})});}
let m=routeMatch(path,'/api/products/:id');if(req.method==='GET'&&m){await requirePermission(req,'products.view');const d=await getProduct(m.id);return d?sendJson(res,200,{ok:true,data:d}):sendError(res,404,'المنتج غير موجود.');}
if(req.method==='POST'&&path==='/api/products'){const u=await requirePermission(req,'products.create');const b=await json(req);return sendJson(res,201,{ok:true,data:await createProduct(b,u.id,null,await localSyncContext(req,b))});}
if(req.method==='PUT'&&m){const u=await requirePermission(req,'products.update');const b=await json(req);return sendJson(res,200,{ok:true,data:await updateProduct(m.id,b,u.id,await localSyncContext(req,b))});}
if(req.method==='DELETE'&&m){const u=await requirePermission(req,'products.delete');return sendJson(res,200,{ok:true,data:await deleteProduct(m.id,u.id,await localSyncContext(req,{}))});}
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
if(req.method==='POST'&&path==='/api/customers'){const u=await requirePermission(req,'customers.create');const b=await json(req);const syncContext=await localSyncContext(req,b);syncContext.userId=u.id;return sendJson(res,201,{ok:true,data:await createCustomer(b,null,syncContext)});}
if(req.method==='GET'&&path==='/api/customers/debts'){await requirePermission(req,'customers.view');return sendJson(res,200,{ok:true,data:await listDebtors(url.searchParams.get('includeInactive')==='true')});}
m=routeMatch(path,'/api/customers/:id');if(req.method==='GET'&&m){await requirePermission(req,'customers.view');return sendJson(res,200,{ok:true,data:await customerDetails(m.id)});}
m=routeMatch(path,'/api/customers/:id/status');if(req.method==='PATCH'&&m){const u=await requirePermission(req,'customers.update');const b=await json(req);if(typeof b.active!=='boolean')throw Object.assign(new Error('حالة العميل غير صالحة.'),{statusCode:400});return sendJson(res,200,{ok:true,data:await setCustomerActive(m.id,b.active,u.id,null,{...(await localSyncContext(req,b)),userId:u.id})});}
m=routeMatch(path,'/api/customers/:id/payments');if(req.method==='POST'&&m){const u=await requirePermission(req,'customers.payment');const b=await json(req);return sendJson(res,201,{ok:true,data:await addCustomerPayment(m.id,b.amount,b.note,u.id,null,{...(await localSyncContext(req,b)),userId:u.id})});} m=routeMatch(path,'/api/customers/:id/payments/:paymentId');if(req.method==='PATCH'&&m){const u=await requirePermission(req,'customers.payment');const b=await json(req);return sendJson(res,200,{ok:true,data:await updateCustomerPayment(m.id,m.paymentId,b.amount,b.note,u.id,null,{...(await localSyncContext(req,b)),userId:u.id})});} m=routeMatch(path,'/api/customers/:id/payments/:paymentId');if(req.method==='DELETE'&&m){const u=await requirePermission(req,'customers.payment');return sendJson(res,200,{ok:true,data:await deleteCustomerPayment(m.id,m.paymentId,u.id,null,{...(await localSyncContext(req,{})),userId:u.id})});}
m=routeMatch(path,'/api/customers/:id');if(req.method==='PUT'&&m){const u=await requirePermission(req,'customers.update');const b=await json(req);const syncContext=await localSyncContext(req,b);syncContext.userId=u.id;return sendJson(res,200,{ok:true,data:await updateCustomer(m.id,b,u.id,syncContext)});}
if(req.method==='GET'&&path==='/api/returns/eligible-products'){
  await requirePermission(req,'sales.return');
  return sendJson(res,200,{
    ok:true,
    data:await listReturnableProducts()
  });
}
if(req.method==='GET'&&path==='/api/sales'){
  await requirePermission(req,'sales.view');
  return sendJson(res,200,{
    ok:true,
    data:await listSales({
      limit:url.searchParams.get('limit')||100,
      from:url.searchParams.get('from'),
      to:url.searchParams.get('to'),
      search:url.searchParams.get('search')||''
    })
  });
}

if(req.method==='POST'&&path==='/api/sales'){
  const u=await requirePermission(req,'sales.create');
  const body=await json(req);
  body.userId=u.id;
  body.syncContext=await localSyncContext(req,body);

  const sale=await createSale(body);

  void sendSalePush({
    saleId:sale.id,
    invoiceNumber:sale.invoice_number||sale.invoiceNumber,
    total:sale.total
  }).then(result=>console.log('[FCM] Sale push result:',result))
    .catch(error=>console.error('[FCM] Sale push dispatch failed:',error?.message||error));

  return sendJson(res,201,{ok:true,data:sale});
}

m=routeMatch(path,'/api/sales/:id');
if(req.method==='PATCH'&&m){
  const u=await requirePermission(req,'sales.update');
  const body=await json(req);
  body.userId=u.id;
  body.syncContext=await localSyncContext(req,body);

  return sendJson(res,200,{
    ok:true,
    data:await updateSale(m.id,body)
  });
}

m=routeMatch(path,'/api/sales/:id/cancel');
if(req.method==='POST'&&m){
  const u=await requirePermission(req,'sales.cancel');
  const body=await json(req);
  body.syncContext=await localSyncContext(req,body);

  return sendJson(res,200,{
    ok:true,
    data:await cancelSale(m.id,{...body,userId:u.id})
  });
}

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
      u.id,
      await localSyncContext(req,b)
    )
  });
}

if(req.method==='POST'&&m){
  const u=await requirePermission(req,'sales.return');
  const b=await json(req);

  return sendJson(res,201,{
    ok:true,
    data:await createReturn(m.id,b.items,b.reason,u.id,null,await localSyncContext(req,b))
  });
}

if(req.method==='GET'&&path==='/api/inventory/stocktake'){
  await requirePermission(req,'inventory.view');
  const asOf=url.searchParams.get('asOf');
  return sendJson(res,200,{
    ok:true,
    data:await listStocktake(asOf)
  });
}

if(req.method==='GET'&&path==='/api/inventory/movements'){
  await requirePermission(req,'inventory.view');
  return sendJson(res,200,{
    ok:true,
    data:await listMovements(url.searchParams.get('limit'))
  });
}

if(req.method==='GET'&&path==='/api/inventory/history'){
  await requirePermission(req,'inventory.view');
  return sendJson(res,200,{
    ok:true,
    data:await listMovements(url.searchParams.get('limit'))
  });
}

if(req.method==='POST'&&path==='/api/inventory/adjust'){
  const u=await requirePermission(req,'inventory.adjust');
  const b=await json(req);

  return sendJson(res,201,{
    ok:true,
    data:await adjustStock(b.productId,b.quantity,b.type,b.note,u.id,null,await localSyncContext(req,b))
  });
}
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
if(req.method==='POST'&&path==='/api/expenses'){const u=await requirePermission(req,'expenses.create');const b=await json(req);return sendJson(res,201,{ok:true,data:await createExpense(b,u.id,null,{...(await localSyncContext(req,b)),userId:u.id})});}m=routeMatch(path,'/api/expenses/:id');if(req.method==='DELETE'&&m){const u=await requirePermission(req,'expenses.delete');return sendJson(res,200,{ok:true,data:await deleteExpense(m.id,u.id,{...(await localSyncContext(req,{})),userId:u.id})});}
if(req.method==='GET'&&path==='/api/reports/dashboard'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await dashboard(url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/top-products'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await topProducts(Number(url.searchParams.get('limit')||10),url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/daily-sales'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await dailySales(url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/expense-summary'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await expenseSummary(url.searchParams.get('from'),url.searchParams.get('to'))});}
if(req.method==='GET'&&path==='/api/reports/debtors'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await debtorSummary(Number(url.searchParams.get('limit')||10))});}
if(req.method==='GET'&&path==='/api/reports/stagnant-products'){await requirePermission(req,'reports.view');return sendJson(res,200,{ok:true,data:await stagnantProducts({days:url.searchParams.get('days')||undefined,limit:url.searchParams.get('limit')||50})});}
if(req.method==='GET'&&path==='/api/backup'){await requirePermission(req,'backup.manage');return sendJson(res,200,{ok:true,data:await getBackupInfo()});}
if(req.method==='POST'&&path==='/api/backup/create'){await requirePermission(req,'backup.manage');return sendJson(res,201,{ok:true,data:await createBackup()});}
if(req.method==='POST'&&path==='/api/backup/restore'){await requirePermission(req,'backup.manage');const b=await json(req);return sendJson(res,200,{ok:true,data:await restoreBackup(b.filename)});}
if(req.method==='GET'&&path==='/api/backup/schedule'){await requirePermission(req,'backup.manage');return sendJson(res,200,{ok:true,data:await getBackupSchedule()});}
if(req.method==='PUT'&&path==='/api/backup/schedule'){await requirePermission(req,'backup.manage');return sendJson(res,200,{ok:true,data:await saveBackupSchedule(await json(req))});}
if(req.method==='GET'&&path==='/api/zakat/overview'){
  await requireAuth(req);
  return sendJson(res,200,{ok:true,data:await getZakatOverview()});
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
  await requireAuth(req);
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
      'كل شيء بالمعقول',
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
m=routeMatch(path,'/api/roles/:role/permissions');if(req.method==='POST'&&m){await requirePermission(req,'permissions.manage');const b=await json(req);return sendJson(res,200,{ok:true,data:await setRolePermissions(m.role,b.permissions||[])});}
if(req.method==='GET'&&path==='/api/users'){await requirePermission(req,'users.manage');return sendJson(res,200,{ok:true,data:await listUsers()});}
if(req.method==='POST'&&path==='/api/users'){await requirePermission(req,'users.manage');return sendJson(res,201,{ok:true,data:await upsertUser(await json(req))});}
m=routeMatch(path,'/api/users/:id/roles');if(req.method==='POST'&&m){await requirePermission(req,'permissions.manage');return sendJson(res,200,{ok:true,data:await setUserRoles(m.id,(await json(req)).roles||[])});}
return sendError(res,404,'المسار غير موجود.');}catch(e){console.error(`[api][${req.requestId}] ${e?.stack||e}`);return sendError(res,Number(e.statusCode)||(e.code==='23505'?409:500),e.message||'حدث خطأ غير متوقع.');}});}
await ensureAdmin();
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
discoverySocket.on('message',(msg,rinfo)=>{
  if(String(msg).trim()!==discoveryPayload)return;
  const body=Buffer.from(JSON.stringify({service:'bazaar-pos',name:'بازار كل شيء بالمعقول',port,version:'1'}),'utf8');
  discoverySocket.send(body,0,body.length,rinfo.port,rinfo.address);
});
discoverySocket.on('error',err=>console.error(`[api] LAN discovery error: ${err.message}`));
discoverySocket.bind(discoveryPort,'0.0.0.0',()=>console.log(`[api] Bazaar LAN discovery listening on UDP ${discoveryPort}`));
server.listen(port,host,()=>{
  const protocol=tlsEnabled?'https':'http';
  console.log(`Bazaar API listening on ${protocol}://${host}:${port}${tlsEnabled?' (TLS enabled)':' (LAN enabled)'}`);
  if(publicBaseUrl) console.log(`[remote] Public API: ${publicBaseUrl}`);
  if(!tlsEnabled) console.warn('[remote] TLS غير مفعّل. لا تعرّض هذا المنفذ مباشرة للإنترنت؛ استخدم HTTPS أو نفقًا/VPN آمنًا.');
  startBackupScheduler();
  startSupabaseSyncWorker();
});
let shuttingDown=false;
async function gracefulShutdown(signal){
  if(shuttingDown)return;
  shuttingDown=true;
  console.log(`[api] shutting down (${signal})...`);
  stopBackupScheduler();
  stopSupabaseSyncWorker();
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
