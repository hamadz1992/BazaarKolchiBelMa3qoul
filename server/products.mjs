import {query,withTransaction,withOptionalTransaction} from './db.mjs';
import {logAuditTx} from './audit.mjs';
async function enqueueProductOutboxTx(client, syncContext, {
  productId,
  eventType,
  product,
  barcodes = []
}) {
  if (!syncContext || syncContext.suppressOutbox === true) return null;

  const deviceId = String(syncContext.deviceId || '').trim();
  const operationId = String(syncContext.operationId || '').trim();

  if (!deviceId || !operationId) {
    throw new Error('Invalid local sync context for product outbox.');
  }

  const result = await client.query(
    `SELECT * FROM enqueue_sync_outbox(
      $1, $2, 'product', $3, $4, $5::jsonb, $6, NULL
    )`,
    [
      deviceId,
      operationId,
      String(productId),
      eventType,
      JSON.stringify({ product, barcodes }),
      syncContext.userId || null
    ]
  );

  return result.rows[0] || null;
}
async function generateUniqueBarcode(c){
  for(let i=0;i<20;i++){
    // Keep manually-created products consistent with Excel-generated internal EAN-13 values.
    // This is an internal code namespace only; it is not a GS1-licensed company prefix.
    const body='629'+String(Math.floor(Math.random()*1e9)).padStart(9,'0');
    let sum=0;for(let j=0;j<12;j++){const n=Number(body[j]);sum+=n*(j%2===0?1:3)}
    const barcode=body+String((10-(sum%10))%10);
    const exists=await c.query('SELECT 1 FROM products WHERE barcode=$1 UNION ALL SELECT 1 FROM product_barcodes WHERE barcode=$1 LIMIT 1',[barcode]);
    if(!exists.rows[0])return barcode;
  }
  throw new Error('تعذر إنشاء باركود تلقائي.');
}

async function normalizeExtraBarcodes(c, productId, primaryBarcode, codes = []) {
  const clean = [...new Set((Array.isArray(codes) ? codes : [])
    .map(x => String(x ?? '').trim()).filter(Boolean))];
  if (primaryBarcode) clean.splice(clean.indexOf(primaryBarcode), clean.includes(primaryBarcode) ? 1 : 0);
  for (const code of clean) {
    const conflict = await c.query(`
      SELECT 1 FROM products WHERE barcode=$1 AND id<>COALESCE($2::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
      UNION ALL SELECT 1 FROM product_barcodes WHERE barcode=$1 AND product_id<>COALESCE($2::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
      LIMIT 1`, [code, productId || null]);
    if (conflict.rowCount) {
      const e = new Error(`الباركود ${code} مرتبط بسلعة أخرى.`); e.statusCode = 409; throw e;
    }
  }
  if (productId) await c.query(`DELETE FROM product_barcodes WHERE product_id=$1`, [productId]);
  for (const code of clean) await c.query(`INSERT INTO product_barcodes(product_id,barcode) VALUES($1,$2)`, [productId, code]);
  return clean;
}


export async function listProducts({search='',active=true}={}) {
  const v=[], w=[];
  if(active!==undefined){v.push(Boolean(active));w.push(`p.active=$${v.length}`)}
  if(search.trim()){
    v.push(`%${search.trim()}%`);
    w.push(`(p.name ILIKE $${v.length} OR COALESCE(p.barcode,'') ILIKE $${v.length} OR EXISTS (SELECT 1 FROM product_barcodes pb WHERE pb.product_id=p.id AND pb.barcode ILIKE $${v.length}))`);
  }
  return (await query(`SELECT p.id,p.barcode,
    COALESCE((SELECT json_agg(code ORDER BY is_primary DESC,code) FROM (SELECT p.barcode AS code,true AS is_primary WHERE p.barcode IS NOT NULL UNION ALL SELECT pb.barcode,false FROM product_barcodes pb WHERE pb.product_id=p.id) bc),'[]'::json) AS barcodes,
    p.name,p.category_id,c.name category,p.unit_id,u.name unit,p.purchase_price,p.sale_price,p.current_stock,p.minimum_stock,p.active,p.created_at,p.updated_at
    FROM products p LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN units u ON u.id=p.unit_id ${w.length?'WHERE '+w.join(' AND '):''} ORDER BY p.name`,v)).rows;
}
export async function getProduct(id){
  return (await query(`SELECT p.id,p.barcode,
    COALESCE((SELECT json_agg(code ORDER BY is_primary DESC,code) FROM (SELECT p.barcode AS code,true AS is_primary WHERE p.barcode IS NOT NULL UNION ALL SELECT pb.barcode,false FROM product_barcodes pb WHERE pb.product_id=p.id) bc),'[]'::json) AS barcodes,
    p.name,p.category_id,c.name category,p.unit_id,u.name unit,p.purchase_price,p.sale_price,p.current_stock,p.minimum_stock,p.active
    FROM products p LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN units u ON u.id=p.unit_id WHERE p.id=$1`,[id])).rows[0]||null;
}

export async function createProduct(d,userId,client=null,syncContext=null){
  const initialStock=Number(d.stock||0);
  if(!Number.isFinite(initialStock)||initialStock<0)throw Object.assign(new Error('رصيد المخزون الافتتاحي غير صالح.'),{statusCode:400});
  const work=async c=>{
    const cat=d.categoryId||(d.category? (await c.query(`SELECT id FROM categories WHERE name=$1 LIMIT 1`,[d.category])).rows[0]?.id:null);
    const unit=d.unitId||(d.unit? (await c.query(`SELECT id FROM units WHERE name=$1 LIMIT 1`,[d.unit])).rows[0]?.id:null);
    const barcode=d.barcode||await generateUniqueBarcode(c);
    const r=await c.query(`INSERT INTO products(id,barcode,name,category_id,unit_id,purchase_price,sale_price,current_stock,minimum_stock,active) VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10,true)) RETURNING *`,[d.id||null,barcode,d.name,cat||null,unit||null,Number(d.purchasePrice||0),Number(d.salePrice||0),initialStock,Number(d.minimumStock||0),d.active]);
    await normalizeExtraBarcodes(c,r.rows[0].id,barcode,d.barcodes||[]);
    if(initialStock!==0)await c.query(`INSERT INTO stock_movements(product_id,type,quantity,note,user_id) VALUES($1,'OPENING',$2,'رصيد افتتاحي',$3)`,[r.rows[0].id,initialStock,userId]);

    const result={...r.rows[0],barcodes:[barcode,...(d.barcodes||[])]};

    await enqueueProductOutboxTx(c,syncContext,{
      productId:r.rows[0].id,
      eventType:'product.created',
      product:r.rows[0],
      barcodes:result.barcodes
    });

    return result;
  };
  return withOptionalTransaction(client,work);
}


export async function updateProduct(id,d,userId,syncContext=null){
  return withTransaction(async c=>{
    const old=await c.query(`SELECT * FROM products WHERE id=$1 FOR UPDATE`,[id]);
    if(!old.rows[0]){const e=new Error('المنتج غير موجود.');e.statusCode=404;throw e;}
    const stock=d.stock===undefined?Number(old.rows[0].current_stock):Number(d.stock);
    if(!Number.isFinite(stock)||stock<0)throw Object.assign(new Error('رصيد المخزون غير صالح.'),{statusCode:400});
    const categoryId=d.categoryId??(d.category?(await c.query(`SELECT id FROM categories WHERE name=$1 LIMIT 1`,[d.category])).rows[0]?.id:null);
    const unitId=d.unitId??(d.unit?(await c.query(`SELECT id FROM units WHERE name=$1 LIMIT 1`,[d.unit])).rows[0]?.id:null);
    const primary=d.barcode??old.rows[0].barcode;
    const r=await c.query(`UPDATE products SET barcode=$1,name=$2,category_id=$3,unit_id=$4,purchase_price=$5,sale_price=$6,current_stock=$7,minimum_stock=$8,active=COALESCE($9,active),updated_at=now() WHERE id=$10 RETURNING *`,[primary,d.name??old.rows[0].name,categoryId??old.rows[0].category_id,unitId??old.rows[0].unit_id,Number(d.purchasePrice??old.rows[0].purchase_price),Number(d.salePrice??old.rows[0].sale_price),stock,Number(d.minimumStock??old.rows[0].minimum_stock),d.active,id]);
    if(Array.isArray(d.barcodes)) await normalizeExtraBarcodes(c,id,primary,d.barcodes);
    const diff=stock-Number(old.rows[0].current_stock);
    if(diff)await c.query(`INSERT INTO stock_movements(product_id,type,quantity,note,user_id) VALUES($1,$2,$3,'تعديل مباشر للرصيد',$4)`,[id,diff>0?'ADJUSTMENT_IN':'ADJUSTMENT_OUT',diff,userId]);
    const extras=(await c.query(`SELECT barcode FROM product_barcodes WHERE product_id=$1 ORDER BY barcode`,[id])).rows.map(x=>x.barcode);
    const result={...r.rows[0],barcodes:[primary,...extras]};

    await enqueueProductOutboxTx(c,syncContext,{
      productId:id,
      eventType:'product.updated',
      product:r.rows[0],
      barcodes:result.barcodes
    });

    return result;
  });
}

export async function deleteProduct(id, userId, syncContext = null) {
  return withTransaction(async c => {
    const r = await c.query(
      `SELECT *
       FROM products
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    const product = r.rows[0];

    if (!product) {
      const e = new Error('المنتج غير موجود.');
      e.statusCode = 404;
      throw e;
    }

    const history = await c.query(
      `SELECT
         EXISTS (SELECT 1 FROM sale_items WHERE product_id = $1) AS has_sales,
         EXISTS (SELECT 1 FROM return_items WHERE product_id = $1) AS has_returns,
         EXISTS (SELECT 1 FROM stock_movements WHERE product_id = $1) AS has_movements`,
      [id]
    );

    const h = history.rows[0];
    const hasHistory = h.has_sales || h.has_returns || h.has_movements;

    const extras = (await c.query(
      `SELECT barcode FROM product_barcodes WHERE product_id = $1`,
      [id]
    )).rows.map(x => x.barcode);

    if (!hasHistory) {
      await enqueueProductOutboxTx(c, syncContext, {
        productId: id,
        eventType: 'product.deleted',
        product: {
          ...product,
          id,
          deleted: true,
          deleteMode: 'hard'
        },
        barcodes: [product.barcode, ...extras].filter(Boolean)
      });

      await c.query(
        `DELETE FROM products WHERE id = $1`,
        [id]
      );

      return { ok: true, deleted: 'hard' };
    }

    const updated = await c.query(
      `UPDATE products
       SET active = false,
           barcode = NULL,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [id]
    );

    await enqueueProductOutboxTx(c, syncContext, {
      productId: id,
      eventType: 'product.deleted',
      product: {
        ...updated.rows[0],
        id,
        deleted: true,
        deleteMode: 'soft'
      },
      barcodes: [product.barcode, ...extras].filter(Boolean)
    });

    return { ok: true, deleted: 'soft' };
  });
}

export async function applySuggestedPrice(
  id,
  suggestedSalePrice,
  userId,
  reason = 'تخفيض مقترح لسلعة راكدة',
  syncContext = null
) {
  return withTransaction(async c => {
    const old = (await c.query(
      `SELECT id,name,purchase_price,sale_price,current_stock
       FROM products
       WHERE id=$1 AND active=true
       FOR UPDATE`,
      [id]
    )).rows[0];

    if (!old) {
      const e = new Error('المنتج غير موجود أو غير نشط.');
      e.statusCode = 404;
      throw e;
    }

    const next = Number(Number(suggestedSalePrice).toFixed(2));
    const purchase = Number(old.purchase_price || 0);

    const setting = (await c.query(
      `SELECT stagnant_min_profit_percent
       FROM store_settings WHERE id=1`
    )).rows[0];

    const minProfitPercent = Number(setting?.stagnant_min_profit_percent ?? 5);
    const minimum = purchase > 0
      ? Number((purchase * (1 + minProfitPercent / 100)).toFixed(2))
      : 0;

    if (!Number.isFinite(next) || next < 0 || next < minimum) {
      const e = new Error(
        `سعر التخفيض يجب ألا يقل عن ${minimum.toFixed(2)} دج.`
      );
      e.statusCode = 400;
      throw e;
    }

    const r = await c.query(
      `UPDATE products
       SET sale_price=$1, updated_at=now()
       WHERE id=$2
       RETURNING *`,
      [next, id]
    );

    await logAuditTx(c, {
      userId,
      action: 'STAGNANT_PRODUCT_DISCOUNT_APPLIED',
      entityType: 'product',
      entityId: id,
      payload: {
        old_sale_price: Number(old.sale_price || 0),
        new_sale_price: next,
        purchase_price: purchase,
        reason
      }
    });

    await enqueueProductOutboxTx(c, syncContext, {
      productId: id,
      eventType: 'product.price_updated',
      product: r.rows[0],
      barcodes: []
    });

    return r.rows[0];
  });
}