import { query, withTransaction } from './db.mjs';
import { rebalanceCustomerPaymentsTx } from './customers.mjs';

function conflict(message) {
  return Object.assign(new Error(message), { syncConflict: true });
}

async function applyProduct(client, event) {
  const product = event.payload?.product;
  if (!product?.id || !product.name) throw conflict('Product event is missing its stable product snapshot.');
  const deleted = event.event_type === 'product.deleted' || product.deleted === true;
  if (deleted) {
    const hard = product.deleteMode === 'hard';
    if (hard) {
      const refs = await client.query(
        'SELECT EXISTS(SELECT 1 FROM sale_items WHERE product_id=$1) OR EXISTS(SELECT 1 FROM stock_movements WHERE product_id=$1) AS used',
        [product.id]
      );
      if (refs.rows[0]?.used) {
        await client.query('UPDATE products SET active=false,barcode=NULL,updated_at=now() WHERE id=$1', [product.id]);
      } else {
        await client.query('DELETE FROM products WHERE id=$1', [product.id]);
      }
      return;
    }
    await client.query('UPDATE products SET active=false,barcode=NULL,updated_at=now() WHERE id=$1', [product.id]);
    return;
  }
  if(event.event_type==='product.updated') {
    const current=(await client.query('SELECT current_stock FROM products WHERE id=$1 FOR UPDATE',[product.id])).rows[0];
    if(current && Number(current.current_stock)!==Number(product.current_stock)) {
      throw conflict('Product update also changed stock; refusing an unsafe absolute stock overwrite.');
    }
  }
  const categoryId=product.category_id && (await client.query('SELECT id FROM categories WHERE id=$1',[product.category_id])).rows[0] ? product.category_id : null;
  const unitId=product.unit_id && (await client.query('SELECT id FROM units WHERE id=$1',[product.unit_id])).rows[0] ? product.unit_id : null;
  await client.query(`
    INSERT INTO products(id,barcode,name,category_id,unit_id,purchase_price,sale_price,current_stock,minimum_stock,active,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11,now()),COALESCE($12,now()))
    ON CONFLICT(id) DO UPDATE SET
      barcode=EXCLUDED.barcode,name=EXCLUDED.name,category_id=EXCLUDED.category_id,
      unit_id=EXCLUDED.unit_id,purchase_price=EXCLUDED.purchase_price,sale_price=EXCLUDED.sale_price,
      minimum_stock=EXCLUDED.minimum_stock,active=EXCLUDED.active,updated_at=GREATEST(products.updated_at,EXCLUDED.updated_at)
  `, [product.id,product.barcode||null,product.name,categoryId,unitId,
    Number(product.purchase_price||0),Number(product.sale_price||0),Number(product.current_stock||0),
    Number(product.minimum_stock||0),product.active!==false,product.created_at||null,product.updated_at||null]);
  const aliases = Array.isArray(event.payload.barcodes) ? event.payload.barcodes : [];
  await client.query('DELETE FROM product_barcodes WHERE product_id=$1', [product.id]);
  for (const code of aliases) {
    const value=String(code||'').trim();
    if (!value || value===product.barcode) continue;
    await client.query('INSERT INTO product_barcodes(product_id,barcode) VALUES($1,$2) ON CONFLICT(barcode) DO NOTHING',[product.id,value]);
  }
}

async function applyCustomer(client,event) {
  const customer=event.payload?.customer;
  if(!customer?.id) throw conflict('Customer event is missing its stable customer snapshot.');
  await client.query(`
    INSERT INTO customers(id,name,phone,address,note,is_default,active,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,false,$6,COALESCE($7,now()),COALESCE($8,now()))
    ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,phone=EXCLUDED.phone,
      address=EXCLUDED.address,note=EXCLUDED.note,active=EXCLUDED.active,
      updated_at=GREATEST(customers.updated_at,EXCLUDED.updated_at)
  `,[customer.id,customer.name,customer.phone||null,customer.address||null,customer.note||null,
    customer.active!==false,customer.created_at||null,customer.updated_at||null]);
}

async function applyStockAdjustment(client,event) {
  const p=event.payload||{};
  const m=p.movement||{};
  const productId=p.productId||m.product_id;
  const quantity=Number(p.quantity??m.quantity);
  const movementId=m.id||event.entity_id;
  const movementType=m.type|| (quantity>0?'ADJUSTMENT_IN':'ADJUSTMENT_OUT');
  if(!productId||!movementId||!Number.isFinite(quantity)||quantity===0)
    throw conflict('Stock adjustment payload is missing a stable movement ID, product, or valid quantity.');

  // The movement ID is the business-level idempotency key. Different relay
  // operations must not apply the same physical stock movement twice.
  const existing=(await client.query(
    'SELECT product_id,type,quantity FROM stock_movements WHERE id=$1 FOR UPDATE',
    [movementId]
  )).rows[0];
  if(existing) {
    if(String(existing.product_id)!==String(productId)||
      String(existing.type)!==String(movementType)||
      Number(existing.quantity)!==quantity)
      throw conflict('Stock movement ID already exists with different product, type, or quantity.');
    return;
  }

  const product=(await client.query('SELECT current_stock FROM products WHERE id=$1 FOR UPDATE',[productId])).rows[0];
  if(!product) throw conflict('Stock adjustment references a product that has not arrived.');
  const next=Number(product.current_stock)+quantity;
  if(next<0) throw conflict('Stock conflict: applying this adjustment would make stock negative.');

  await client.query(`
    INSERT INTO stock_movements(id,product_id,type,quantity,reference_type,reference_id,note,created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8,now()))
  `,[movementId,productId,movementType,quantity,m.reference_type||null,m.reference_id||null,m.note||null,m.created_at||null]);
  await client.query('UPDATE products SET current_stock=$1,updated_at=now() WHERE id=$2',[next,productId]);
}

async function applyCustomerPayment(client,event) {
  const customerId=event.payload?.customerId;
  const payment=event.payload?.payment;
  if(!customerId||!payment?.id) throw conflict('Customer payment event is missing its stable identifiers.');
  const customer=(await client.query('SELECT id FROM customers WHERE id=$1 FOR UPDATE',[customerId])).rows[0];
  if(!customer) throw conflict('Customer payment references a customer that has not arrived.');
  if(event.event_type==='customer_payment.deleted') {
    await client.query('DELETE FROM customer_payment_allocations WHERE customer_payment_id=$1',[payment.id]);
    await client.query('DELETE FROM customer_payments WHERE id=$1 AND customer_id=$2',[payment.id,customerId]);
  } else if(event.event_type==='customer_payment.created') {
    const inserted=await client.query(
      'INSERT INTO customer_payments(id,customer_id,amount,note,user_id,created_at) VALUES($1,$2,$3,$4,NULL,COALESCE($5,now())) ON CONFLICT(id) DO NOTHING RETURNING id',
      [payment.id,customerId,Number(payment.amount),payment.note||null,payment.created_at||null]
    );
    if(!inserted.rowCount) {
      const existing=(await client.query('SELECT customer_id,amount,source_sale_id FROM customer_payments WHERE id=$1 FOR UPDATE',[payment.id])).rows[0];
      if(!existing||String(existing.customer_id)!==String(customerId)||Number(existing.amount)!==Number(payment.amount)||existing.source_sale_id)
        throw conflict('Customer-payment ID already exists with different data.');
    }
  } else if(event.event_type==='customer_payment.updated') {
    const updated=await client.query('UPDATE customer_payments SET amount=$1,note=$2 WHERE id=$3 AND customer_id=$4 RETURNING id',[Number(payment.amount),payment.note||null,payment.id,customerId]);
    if(!updated.rowCount) throw conflict('Updated customer payment does not exist on this device.');
  } else {
    throw conflict('Unsupported customer payment event: '+event.event_type);
  }
  await rebalanceCustomerPaymentsTx(client,customerId);
}
async function applyCatalogRow(client,event,kind) {
  const key=kind==='category'?'category':'unit';
  const row=event.payload?.[key];
  if(!row?.id||!row?.name) throw conflict(kind+' event is missing its stable snapshot.');
  const table=kind==='category'?'categories':'units';
  if(event.event_type===kind+'.deactivated') {
    await client.query('UPDATE '+table+' SET active=false WHERE id=$1',[row.id]);
    return;
  }
  if(![kind+'.created',kind+'.updated'].includes(event.event_type))
    throw conflict('Unsupported '+kind+' event: '+event.event_type);
  if(kind==='category') {
    await client.query(`
      INSERT INTO categories(id,name,active) VALUES($1,$2,$3)
      ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,active=EXCLUDED.active
    `,[row.id,row.name,row.active!==false]);
  } else {
    await client.query(`
      INSERT INTO units(id,name,symbol,active) VALUES($1,$2,$3,$4)
      ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,symbol=EXCLUDED.symbol,active=EXCLUDED.active
    `,[row.id,row.name,row.symbol||null,row.active!==false]);
  }
}

async function applyExpense(client,event) {
  const expense=event.payload?.expense;
  if(!expense?.id) throw conflict('Expense event is missing its stable expense snapshot.');
  if(event.event_type==='expense.cancelled') {
    await client.query(`
      UPDATE expenses SET status='cancelled',cancelled_at=COALESCE($2,now()),
        updated_at=COALESCE($3,now()),cancel_reason=COALESCE($4,'إلغاء مصروف')
      WHERE id=$1
    `,[expense.id,expense.cancelled_at||null,expense.updated_at||null,expense.cancel_reason||null]);
    return;
  }
  await client.query(`
    INSERT INTO expenses(id,amount,category,note,created_at,status,user_id)
    VALUES($1,$2,$3,$4,COALESCE($5,now()),'active',NULL)
    ON CONFLICT(id) DO NOTHING
  `,[expense.id,Number(expense.amount),expense.category||'عام',expense.note||null,expense.created_at||null]);
}

async function applySaleCreated(client,event) {
  const sale=event.payload?.sale;
  const items=event.payload?.items;
  if(!sale?.id||!sale.invoice_number||!Array.isArray(items)||!items.length)
    throw conflict('Sale event is missing its stable sale snapshot or items.');
  if(items.some(item=>!(item.saleItemId||item.sale_item_id)))
    throw conflict('Sale event is missing stable sale-item IDs required for later returns.');
  const existing=await client.query('SELECT id FROM sales WHERE id=$1 OR invoice_number=$2 FOR UPDATE',[sale.id,sale.invoice_number]);
  if(existing.rows.length) {
    if(String(existing.rows[0].id)===String(sale.id)) return;
    throw conflict('Invoice number already belongs to a different local sale.');
  }
  if(sale.customer_id) {
    const customer=await client.query('SELECT id FROM customers WHERE id=$1',[sale.customer_id]);
    if(!customer.rows[0]) throw conflict('Sale references a customer that has not arrived.');
  }
  for(const item of items) {
    if(item.itemType==='direct_amount'||item.item_type==='direct_amount'||!item.productId) continue;
    const product=await client.query('SELECT current_stock FROM products WHERE id=$1 FOR UPDATE',[item.productId]);
    if(!product.rows[0]) throw conflict('Sale references a product that has not arrived.');
    if(Number(product.rows[0].current_stock)<Number(item.quantity))
      throw conflict('Stock conflict: sale rejected because local stock is insufficient.');
  }
  await client.query(`
    INSERT INTO sales(id,invoice_number,customer_id,user_id,created_at,payment_method,subtotal,discount,total,paid,change_amount,status)
    VALUES($1,$2,$3,NULL,COALESCE($4,now()),$5,$6,$7,$8,$9,$10,$11)
  `,[sale.id,sale.invoice_number,sale.customer_id||null,sale.created_at||null,sale.payment_method||'cash',
    sale.subtotal,sale.discount,sale.total,sale.paid,sale.change_amount||0,sale.status||'completed']);
  for(const item of items) {
    const direct=item.itemType==='direct_amount'||item.item_type==='direct_amount'||!item.productId;
    await client.query(`
      INSERT INTO sale_items(id,sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    `,[item.saleItemId||item.sale_item_id||null,sale.id,direct?null:item.productId||item.product_id||null,item.name||item.product_name||'عنصر',item.barcode||null,
      item.unitPrice??item.unit_price??0,item.purchasePrice??item.purchase_price??0,item.quantity,
      item.lineTotal??item.line_total??0,direct?'direct_amount':'product']);
    if(!direct) {
      await client.query('UPDATE products SET current_stock=current_stock-$1,updated_at=now() WHERE id=$2',[item.quantity,item.productId]);
      await client.query(`
        INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note)
        VALUES($1,'SALE',$2,'sale',$3,'مزامنة بيع')
      `,[item.productId,-Number(item.quantity),sale.id]);
    }
  }
  await client.query('INSERT INTO payments(sale_id,method,amount,user_id) VALUES($1,$2,$3,NULL)',[sale.id,sale.payment_method||'cash',Number(sale.paid||0)]);

  const generatedPayments=event.payload?.generatedCustomerPayments;
  if(!Array.isArray(generatedPayments))
    throw conflict('Sale event is missing the generated customer-payment snapshot; refusing to apply an incomplete customer ledger event.');
  for(const payment of generatedPayments) {
    if(!payment?.id||String(payment.source_sale_id)!==String(sale.id)||String(payment.customer_id)!==String(sale.customer_id))
      throw conflict('Sale-generated customer payment is missing stable sale/customer linkage.');
    const insertedPayment=await client.query(`
      INSERT INTO customer_payments(id,customer_id,amount,note,user_id,source_sale_id,created_at)
      VALUES($1,$2,$3,$4,NULL,$5,COALESCE($6,now()))
      ON CONFLICT(id) DO NOTHING
      RETURNING id
    `,[payment.id,payment.customer_id,Number(payment.amount),payment.note||null,sale.id,payment.created_at||null]);
    if(!insertedPayment.rowCount) {
      const existingPayment=(await client.query(
        'SELECT customer_id,amount,source_sale_id FROM customer_payments WHERE id=$1 FOR UPDATE',
        [payment.id]
      )).rows[0];
      if(!existingPayment||
        String(existingPayment.customer_id)!==String(payment.customer_id)||
        String(existingPayment.source_sale_id)!==String(sale.id)||
        Number(existingPayment.amount)!==Number(payment.amount))
        throw conflict('Sale-generated customer-payment ID already exists with different financial data.');
    }
  }
  if(sale.customer_id) await rebalanceCustomerPaymentsTx(client,sale.customer_id);
}

async function applySaleCancelled(client,event) {
  const sale=event.payload?.sale;
  if(!sale?.id) throw conflict('Sale cancellation is missing its sale snapshot.');
  const current=(await client.query('SELECT status,customer_id FROM sales WHERE id=$1 FOR UPDATE',[sale.id])).rows[0];
  if(!current) throw conflict('Cannot cancel a sale that is not present locally.');
  if(current.status==='cancelled') return;
  const hasReturns=(await client.query(
    'SELECT EXISTS(SELECT 1 FROM returns WHERE sale_id=$1) AS has_returns',
    [sale.id]
  )).rows[0]?.has_returns;
  if(hasReturns) throw conflict('Cannot cancel a sale after any return has been recorded; stock restoration would otherwise be duplicated.');
  // Reverse the customer payment generated by this invoice before recalculating
  // the customer's remaining allocations, matching the source-device workflow.
  await client.query('DELETE FROM customer_payments WHERE source_sale_id=$1',[sale.id]);
  const items=(await client.query("SELECT product_id,quantity,item_type FROM sale_items WHERE sale_id=$1 FOR UPDATE",[sale.id])).rows;
  for(const item of items) {
    if(item.item_type!=='product'||!item.product_id) continue;
    await client.query('UPDATE products SET current_stock=current_stock+$1,updated_at=now() WHERE id=$2',[item.quantity,item.product_id]);
    await client.query(`
      INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note)
      VALUES($1,'CANCEL',$2,'sale',$3,'مزامنة إلغاء بيع')
    `,[item.product_id,item.quantity,sale.id]);
  }
  await client.query("UPDATE sales SET status='cancelled',cancelled_at=COALESCE($2,now()),cancel_reason=$3,updated_at=now() WHERE id=$1",
    [sale.id,sale.cancel_reason||null,sale.cancel_reason||'إلغاء الفاتورة']);
  if(current.customer_id) await rebalanceCustomerPaymentsTx(client,current.customer_id);
}


async function applyReturnCreated(client,event) {
  const payload=event.payload||{};
  const ret=payload.return;
  const saleId=payload.saleId||ret?.sale_id;
  const items=payload.items;
  if(!ret?.id||!saleId||!Array.isArray(items)||!items.length)
    throw conflict('Return event is missing its stable return and item snapshots.');
  const sale=(await client.query('SELECT * FROM sales WHERE id=$1 FOR UPDATE',[saleId])).rows[0];
  if(!sale) throw conflict('Return references a sale that has not arrived.');
  const existing=(await client.query('SELECT id FROM returns WHERE id=$1 FOR UPDATE',[ret.id])).rows[0];
  if(existing) return;
  for(const item of items) {
    if(!item.saleItemId||!item.productId||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0)
      throw conflict('Return item payload is invalid.');
    const sold=(await client.query('SELECT id,product_id,quantity,unit_price,item_type FROM sale_items WHERE id=$1 AND sale_id=$2 FOR UPDATE',[item.saleItemId,saleId])).rows[0];
    if(!sold||sold.item_type!=='product'||String(sold.product_id)!==String(item.productId))
      throw conflict('Return item does not match the original sale item.');
    const prior=(await client.query('SELECT COALESCE(SUM(quantity),0) AS quantity FROM return_items WHERE sale_item_id=$1',[item.saleItemId])).rows[0];
    if(Number(prior.quantity)+Number(item.quantity)>Number(sold.quantity))
      throw conflict('Return quantity exceeds the remaining sold quantity.');
  }
  await client.query(
    'INSERT INTO returns(id,sale_id,customer_id,user_id,reason,total) VALUES($1,$2,$3,NULL,$4,$5)',
    [ret.id,saleId,sale.customer_id||null,ret.reason||null,Number(ret.total||0)]
  );
  for(const item of items) {
    await client.query(
      'INSERT INTO return_items(return_id,sale_item_id,product_id,quantity,unit_price,line_total,refund_total) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [ret.id,item.saleItemId,item.productId,Number(item.quantity),Number(item.unitPrice),Number(item.lineTotal),Number(item.refundTotal)]
    );
    await client.query('UPDATE products SET current_stock=current_stock+$1,updated_at=now() WHERE id=$2',[Number(item.quantity),item.productId]);
    await client.query(
      "INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note) VALUES($1,'RETURN',$2,'return',$3,'مزامنة مرتجع')",
      [item.productId,Number(item.quantity),ret.id]
    );
  }
  const totals=(await client.query(`
    SELECT si.quantity,COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.sale_item_id=si.id),0) AS returned
    FROM sale_items si WHERE si.sale_id=$1 AND si.item_type='product'
  `,[saleId])).rows;
  const complete=totals.length>0&&totals.every(x=>Number(x.returned)>=Number(x.quantity));
  await client.query('UPDATE sales SET status=$2,updated_at=now() WHERE id=$1',[saleId,complete?'returned':'partially_returned']);
  if(sale.customer_id) await rebalanceCustomerPaymentsTx(client,sale.customer_id);
}

async function dispatch(client,event) {
  switch(event.event_type) {
    case 'category.created':
    case 'category.updated':
    case 'category.deactivated': return applyCatalogRow(client,event,'category');
    case 'unit.created':
    case 'unit.updated':
    case 'unit.deactivated': return applyCatalogRow(client,event,'unit');
    case 'product.created':
    case 'product.updated':
    case 'product.price_updated':
    case 'product.deleted': return applyProduct(client,event);
    case 'customer.created':
    case 'customer.updated':
    case 'customer.activated':
    case 'customer.deactivated': return applyCustomer(client,event);
    case 'stock.adjusted': return applyStockAdjustment(client,event);
    case 'customer_payment.created':
    case 'customer_payment.updated':
    case 'customer_payment.deleted': return applyCustomerPayment(client,event);
    case 'expense.created':
    case 'expense.cancelled': return applyExpense(client,event);
    case 'return.created': return applyReturnCreated(client,event);
    case 'product.returned': {
      const returns=event.payload?.return?.returns;
      if(!Array.isArray(returns)||!returns.length) throw conflict('Product return event is missing its return snapshots.');
      for(const ret of returns) {
        await applyReturnCreated(client,{...event,payload:{saleId:ret.sale_id,return:ret,items:ret.items}});
      }
      return;
    }
    case 'sale.created': return applySaleCreated(client,event);
    case 'sale.updated':
      // An update replaces sale items, stock movements, payments and may move
      // customer debt between accounts. The current event snapshot does not
      // include the old revision or the exact generated customer-payment
      // allocation, so replaying it as an overwrite would corrupt accounting.
      // Keep it visible as a terminal conflict until the producer emits a
      // complete, revisioned before/after settlement snapshot.
      throw conflict('Sale update requires a revisioned before/after snapshot including customer-payment settlement; no local data was changed.');
    case 'sale.cancelled': return applySaleCancelled(client,event);
    default: throw conflict(`Unsupported inbound event type: ${event.event_type}`);
  }
}

export async function processSyncInbox(batchSize=25) {
  const limit=Math.min(100,Math.max(1,Number(batchSize)||25));
  const rows=(await query(`
    SELECT id FROM sync_inbox
    WHERE status IN ('received','failed') AND next_attempt_at<=now()
    ORDER BY sequence
    LIMIT $1
  `,[limit])).rows;
  let applied=0,conflicts=0,failed=0;
  for(const row of rows) {
    try {
      const didApply = await withTransaction(async client=>{
        const locked=(await client.query('SELECT * FROM sync_inbox WHERE id=$1 FOR UPDATE',[row.id])).rows[0];
        if(!locked||!['received','failed'].includes(locked.status)) return false;
        await dispatch(client,locked);
        await client.query("UPDATE sync_inbox SET status='applied',attempts=attempts+1,applied_at=now(),last_error=NULL WHERE id=$1",[row.id]);
        return true;
      });
      if(didApply) applied++;
    } catch(error) {
      const message=String(error?.message||error).slice(0,2000);
      const isConflict=error?.syncConflict===true || Number(error?.statusCode)===409 || error?.code==='23505' || error?.code==='23503';
      await query(`
        UPDATE sync_inbox SET status=$2::varchar,attempts=attempts+1,last_error=$3,
          next_attempt_at=CASE WHEN $2::varchar='failed'
            THEN now()+LEAST(3600,POWER(2,LEAST(attempts,10))::integer)*interval '1 second'
            ELSE next_attempt_at END
        WHERE id=$1 AND status IN ('received','failed')
      `,[row.id,isConflict?'conflict':'failed',message]);
      if(isConflict) conflicts++; else failed++;
    }
  }
  return {applied,conflicts,failed};
}
