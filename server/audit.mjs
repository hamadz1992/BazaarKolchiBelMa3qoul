import { getRequestContext } from './http.mjs';
export async function logAuditTx(client,{userId=null,action,entityType=null,entityId=null,payload={}}={}){
  const requestId = getRequestContext()?.requestId || null;
  const auditPayload = {...(payload || {}), ...(requestId ? {request_id: requestId} : {})};
  await client.query(
    `INSERT INTO audit_logs(user_id,action,entity_type,entity_id,payload) VALUES($1,$2,$3,$4,$5::jsonb)`,
    [userId,action,entityType,entityId,JSON.stringify(auditPayload)]
  );
}
