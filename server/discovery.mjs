// The shop name shown to other devices comes from the store settings, never a fixed string.
export async function currentShopName(query){
  try{const r=await query('SELECT store_name FROM store_settings WHERE id=1');return String(r.rows?.[0]?.store_name||'').trim();}
  catch{return '';}
}

export async function discoveryInfo(query,port){
  return {service:'bazaar-pos',name:await currentShopName(query),port,version:'1'};
}
