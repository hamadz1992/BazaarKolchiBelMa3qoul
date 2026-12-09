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
  const opening=event.payload?.openingStockMovement;
  if(event.event_type==='product.created'&&opening){
    const movementId=String(opening.id||''),quantity=Number(opening.quantity);
    if(!movementId||!Number.isFinite(quantity)||quantity<=0||Math.abs(quantity-Number(product.current_stock||0))>0.000001)throw conflict('Opening stock movement does not match the product opening balance.');
    const existingMovement=(await client.query('SELECT product_id,type,quantity FROM stock_movements WHERE id=$1 FOR UPDATE',[movementId])).rows[0];
    if(existingMovement){if(String(existingMovement.product_id)!==String(product.id)||String(existingMovement.type)!=='OPENING'||Number(existingMovement.quantity)!==quantity)throw conflict('Opening stock movement ID already exists with different data.')}
    else await client.query("INSERT INTO stock_movements(id,product_id,type,quantity,note,created_at) VALUES($1,$2,'OPENING',$3,$4,COALESCE($5,now()))",[movementId,product.id,quantity,opening.note||'رصيد افتتاحي',opening.created_at||null]);
  }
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
      'INSERT INTO customer_payments(id,customer_id,amount,note,user_id,created_at) VALUES($1,$2,$3,$4,$5,COALESCE($6,now())) ON CONFLICT(id) DO NOTHING RETURNING id',
      [payment.id,customerId,Number(payment.amount),payment.note||null,payment.user_id||null,payment.created_at||null]
    );
    if(!inserted.rowCount) {
      const existing=(await client.query('SELECT customer_id,amount,source_sale_id FROM customer_payments WHERE id=$1 FOR UPDATE',[payment.id])).rows[0];
      if(!existing||String(existing.customer_id)!==String(customerId)||Number(existing.amount)!==Number(payment.amount)||existing.source_sale_id)
        throw conflict('Customer-payment ID already exists with different data.');
    }
  } else if(event.event_type==='customer_payment.updated') {
    const updated=await client.query('UPDATE customer_payments SET amount=$1,note=$2,user_id=COALESCE($3,user_id) WHERE id=$4 AND customer_id=$5 RETURNING id',[Number(payment.amount),payment.note||null,payment.user_id||null,payment.id,customerId]);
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
  const requestedProductQuantities=new Map();
  for(const item of items) {
    const direct=item.itemType==='direct_amount'||item.item_type==='direct_amount';
    const productId=item.productId||item.product_id;
    if(direct||!productId) continue;
    const quantity=Number(item.quantity);
    if(!Number.isFinite(quantity)||quantity<=0)
      throw conflict('Sale item quantity must be a finite positive number.');
    const key=String(productId);
    requestedProductQuantities.set(key,(requestedProductQuantities.get(key)||0)+Math.round(quantity*1000));
  }
  // Lock every SKU once in deterministic order and validate aggregate demand,
  // not each duplicate line independently.
  for(const [productId,requestedQuantity] of [...requestedProductQuantities.entries()].sort(([a],[b])=>a.localeCompare(b))) {
    const product=await client.query('SELECT current_stock FROM products WHERE id=$1 FOR UPDATE',[productId]);
    if(!product.rows[0]) throw conflict('Sale references a product that has not arrived.');
    if(Math.round(Number(product.rows[0].current_stock)*1000)<requestedQuantity)
      throw conflict('Stock conflict: sale rejected because local stock is insufficient.');
  }
  await client.query(`
    INSERT INTO sales(id,invoice_number,customer_id,user_id,created_at,payment_method,subtotal,discount,total,paid,change_amount,status)
    VALUES($1,$2,$3,NULL,COALESCE($4,now()),$5,$6,$7,$8,$9,$10,$11)
  `,[sale.id,sale.invoice_number,sale.customer_id||null,sale.created_at||null,sale.payment_method||'cash',
    sale.subtotal,sale.discount,sale.total,sale.paid,sale.change_amount||0,sale.status||'completed']);
  for(const item of items) {
    const direct=item.itemType==='direct_amount'||item.item_type==='direct_amount'||!(item.productId||item.product_id);
    const productId=item.productId||item.product_id||null;
    await client.query(`
      INSERT INTO sale_items(id,sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    `,[item.saleItemId||item.sale_item_id||null,sale.id,direct?null:productId,item.name||item.product_name||'عنصر',item.barcode||null,
      item.unitPrice??item.unit_price??0,item.purchasePrice??item.purchase_price??0,item.quantity,
      item.lineTotal??item.line_total??0,direct?'direct_amount':'product']);
    if(!direct) {
      await client.query('UPDATE products SET current_stock=current_stock-$1,updated_at=now() WHERE id=$2',[item.quantity,productId]);
      await client.query(`
        INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note)
        VALUES($1,'SALE',$2,'sale',$3,'مزامنة بيع')
      `,[item.productId,-Number(item.quantity),sale.id]);
    }
  }
  const paymentRows=event.payload?.payments;
  if (Array.isArray(paymentRows)) {
    for (const payment of paymentRows) {
      if (!payment?.id || String(payment.sale_id)!==String(sale.id) ||
          !Number.isFinite(Number(payment.amount)) || Number(payment.amount)<0) {
        throw conflict('Sale payment snapshot is invalid or is not linked to this sale.');
      }
      await client.query(
        'INSERT INTO payments(id,sale_id,method,amount,user_id,created_at) VALUES($1,$2,$3,$4,NULL,COALESCE($5,now()))',
        [payment.id,sale.id,payment.method||sale.payment_method||'cash',Number(payment.amount),payment.created_at||null]
      );
    }
  } else {
    await client.query('INSERT INTO payments(sale_id,method,amount,user_id) VALUES($1,$2,$3,NULL)',[sale.id,sale.payment_method||'cash',Number(sale.paid||0)]);
  }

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
  if (Array.isArray(event.payload?.paymentAllocations)) {
    const generatedIds = generatedPayments.map(payment=>payment.id);
    const allocations = generatedIds.length
      ? (await client.query(
          'SELECT id,customer_payment_id,sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[]) ORDER BY customer_payment_id,sale_id',
          [generatedIds]
        )).rows
      : [];
    assertSnapshotRows(allocations,event.payload.paymentAllocations,[
      ['customer_payment_id','id'],['sale_id','id'],['amount','number']
    ],'Sale-created customer-payment allocations');
  }
}


function normalizedSnapshotValue(value, kind) {
  if (value === undefined || value === null) return null;
  if (kind === 'number') {
    const number = Number(value);
    return Number.isFinite(number) ? number : 'invalid:' + String(value);
  }
  if (kind === 'date') {
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : 'invalid:' + String(value);
  }
  return String(value);
}

function assertSnapshotRows(actual, expected, fields, label) {
  if (!Array.isArray(expected)) throw conflict(label + ' snapshot is missing.');
  const normalize = row => fields.map(([field, kind]) => normalizedSnapshotValue(row?.[field], kind));
  const sort = rows => rows.map(normalize).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (JSON.stringify(sort(actual)) !== JSON.stringify(sort(expected))) {
    throw conflict(label + ' differs from the revision before-snapshot; refusing to overwrite divergent local data.');
  }
}

async function applySaleUpdated(client,event) {
  const revision = event.payload?.revision;
  const before = revision?.before;
  const after = revision?.after;
  if (revision?.contractVersion !== 1 || !Number.isSafeInteger(Number(revision.revisionNo)) ||
      Number(revision.revisionNo) < 1 || !before?.sale?.id || !after?.sale?.id ||
      String(before.sale.id) !== String(after.sale.id) ||
      !Array.isArray(before.items) || !Array.isArray(after.items) ||
      !Array.isArray(before.payments) || !Array.isArray(after.payments) ||
      !Array.isArray(before.generatedCustomerPayments) || !Array.isArray(after.generatedCustomerPayments) ||
      !Array.isArray(before.paymentAllocations) || !Array.isArray(after.paymentAllocations) ||
      !before.customerLedger || !after.customerLedger ||
      !Array.isArray(before.customerLedger.customerIds) || !Array.isArray(after.customerLedger.customerIds) ||
      !Array.isArray(before.customerLedger.payments) || !Array.isArray(after.customerLedger.payments) ||
      !Array.isArray(before.customerLedger.allocations) || !Array.isArray(after.customerLedger.allocations) ||
      before.customerLedger.payments.length>20000 || after.customerLedger.payments.length>20000 ||
      before.customerLedger.allocations.length>20000 || after.customerLedger.allocations.length>20000 ||
      before.items.length>20000 || after.items.length>20000) {
    throw conflict('Sale update revision contract is incomplete or unsupported.');
  }

  const saleId = String(after.sale.id);
  const current = (await client.query('SELECT * FROM sales WHERE id=$1 FOR UPDATE',[saleId])).rows[0];
  if (!current) throw conflict('Cannot update a sale that is not present locally.');
  const expectedRevision = Number((await client.query(
    'SELECT COALESCE(MAX(revision_no),0)+1 AS next_revision FROM sale_revisions WHERE sale_id=$1',[saleId]
  )).rows[0].next_revision);
  if (Number(revision.revisionNo) !== expectedRevision) {
    throw conflict('Sale revision is out of order; expected revision ' + expectedRevision + '.');
  }
  if (String(after.sale.invoice_number)!==String(current.invoice_number)) {
    throw conflict('Sale revision cannot change the immutable invoice number.');
  }
  if (current.status === 'cancelled') throw conflict('Cannot revise a cancelled sale.');
  const hasReturns = (await client.query(
    'SELECT EXISTS(SELECT 1 FROM returns WHERE sale_id=$1) AS has_returns',[saleId]
  )).rows[0]?.has_returns;
  if (hasReturns) throw conflict('Sale update is not allowed after a return; no stock or ledger rows were changed.');

  const oldCustomerId = current.customer_id ? String(current.customer_id) : null;
  const newCustomerId = after.sale.customer_id ? String(after.sale.customer_id) : null;
  const customerIds = [...new Set([oldCustomerId,newCustomerId].filter(Boolean))].sort();
  if (JSON.stringify(before.customerLedger.customerIds.map(String).sort())!==JSON.stringify(customerIds) ||
      JSON.stringify(after.customerLedger.customerIds.map(String).sort())!==JSON.stringify(customerIds)) {
    throw conflict('Sale revision customer-ledger scope does not match the before/after customers.');
  }
  if (customerIds.length) {
    const lockedCustomers = (await client.query(
      'SELECT id FROM customers WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[customerIds]
    )).rows;
    if (lockedCustomers.length !== customerIds.length) {
      throw conflict('Sale revision references a customer that has not arrived.');
    }
  }


  const saleFields = [
    ['id','id'],['invoice_number','text'],['customer_id','text'],['payment_method','text'],
    ['subtotal','number'],['discount','number'],['total','number'],['paid','number'],
    ['change_amount','number'],['status','text'],['created_at','date']
  ];
  assertSnapshotRows([current],[before.sale],saleFields,'Sale header');

  const currentItems = (await client.query(
    'SELECT * FROM sale_items WHERE sale_id=$1 ORDER BY id FOR UPDATE',[saleId]
  )).rows;
  const itemFields = [
    ['id','id'],['sale_id','id'],['product_id','text'],['product_name','text'],['barcode','text'],
    ['unit_price','number'],['purchase_price','number'],['quantity','number'],['line_total','number'],['item_type','text']
  ];
  assertSnapshotRows(currentItems,before.items,itemFields,'Sale items');

  const currentPayments = (await client.query(
    'SELECT * FROM payments WHERE sale_id=$1 ORDER BY id FOR UPDATE',[saleId]
  )).rows;
  const paymentFields = [
    ['id','id'],['sale_id','id'],['method','text'],['amount','number'],['created_at','date']
  ];
  assertSnapshotRows(currentPayments,before.payments,paymentFields,'Sale payments');

  const currentGenerated = (await client.query(
    'SELECT * FROM customer_payments WHERE source_sale_id=$1 ORDER BY created_at,id FOR UPDATE',[saleId]
  )).rows;
  const generatedFields = [
    ['id','id'],['customer_id','text'],['amount','number'],['note','text'],
    ['source_sale_id','id'],['created_at','date']
  ];
  assertSnapshotRows(currentGenerated,before.generatedCustomerPayments,generatedFields,'Generated customer payments');


  const currentLedgerPayments = customerIds.length
    ? (await client.query(
        'SELECT * FROM customer_payments WHERE customer_id=ANY($1::uuid[]) ORDER BY customer_id,created_at,id FOR UPDATE',[customerIds]
      )).rows
    : [];
  assertSnapshotRows(currentLedgerPayments,before.customerLedger.payments,generatedFields,'Affected customer ledger payments');
  const currentLedgerPaymentIds=currentLedgerPayments.map(row=>row.id);
  const currentLedgerAllocations=currentLedgerPaymentIds.length
    ? (await client.query(
        'SELECT id,customer_payment_id,sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[]) ORDER BY customer_payment_id,sale_id FOR UPDATE',
        [currentLedgerPaymentIds]
      )).rows
    : [];
  assertSnapshotRows(currentLedgerAllocations,before.customerLedger.allocations,[
    ['customer_payment_id','id'],['sale_id','id'],['amount','number']
  ],'Affected customer ledger allocations');

  const beforeGeneratedIds = before.generatedCustomerPayments.map(row=>row.id);
  const currentAllocations = beforeGeneratedIds.length
    ? (await client.query(
        'SELECT id,customer_payment_id,sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[]) ORDER BY customer_payment_id,sale_id FOR UPDATE',
        [beforeGeneratedIds]
      )).rows
    : [];
  const allocationFields = [
    ['customer_payment_id','id'],['sale_id','id'],['amount','number']
  ];
  assertSnapshotRows(currentAllocations,before.paymentAllocations,allocationFields,'Generated payment allocations');

  const aggregateQuantities = items => {
    const map = new Map();
    for (const item of items) {
      const productId = item.product_id || item.productId || null;
      const kind = item.item_type || item.itemType || (productId ? 'product' : 'direct_amount');
      if (kind !== 'product' || !productId) continue;
      const quantity = Number(item.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) throw conflict('Sale revision contains an invalid product quantity.');
      map.set(String(productId),(map.get(String(productId))||0)+Math.round(quantity*1000));
    }
    return map;
  };
  const oldQuantities = aggregateQuantities(before.items);
  const newQuantities = aggregateQuantities(after.items);
  const productIds = [...new Set([...oldQuantities.keys(),...newQuantities.keys()])].sort();
  const productRows = productIds.length
    ? (await client.query('SELECT id,current_stock FROM products WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[productIds])).rows
    : [];
  if (productRows.length !== productIds.length) throw conflict('Sale revision references a product that is not present locally.');
  const stockByProduct = new Map(productRows.map(row=>[String(row.id),Math.round(Number(row.current_stock)*1000)]));
  for (const productId of productIds) {
    const delta = (oldQuantities.get(productId)||0) - (newQuantities.get(productId)||0);
    const currentStock = stockByProduct.get(productId);
    if (!Number.isFinite(currentStock) || currentStock + delta < 0) {
      throw conflict('Sale revision would make stock negative for product ' + productId + '.');
    }
  }

  const cents = value => Math.round(Number(value||0)*100);
  if (after.sale.status!=='completed' ||
      !Number.isFinite(Number(after.sale.subtotal)) || cents(after.sale.subtotal)<0 ||
      !Number.isFinite(Number(after.sale.discount)) || cents(after.sale.discount)<0 ||
      cents(after.sale.discount)>cents(after.sale.subtotal) ||
      cents(after.sale.total)!==cents(after.sale.subtotal)-cents(after.sale.discount) ||
      !Number.isFinite(Number(after.sale.paid)) || cents(after.sale.paid)<0) {
    throw conflict('Sale revision after-header totals or status are invalid.');
  }
  const afterItemIds=new Set();
  for (const item of after.items) {
    const itemType=item.item_type||item.itemType||(item.product_id||item.productId?'product':'direct_amount');
    if (!item?.id || afterItemIds.has(String(item.id)) || String(item.sale_id)!==saleId ||
        !Number.isFinite(Number(item.quantity)) || Number(item.quantity)<=0 ||
        !Number.isFinite(Number(item.line_total)) || cents(item.line_total)<0 ||
        !['product','direct_amount'].includes(itemType) ||
        (itemType==='product'&&!(item.product_id||item.productId))) {
      throw conflict('Sale revision after-items are invalid or missing stable IDs.');
    }
    afterItemIds.add(String(item.id));
  }
  if(after.items.reduce((sum,item)=>sum+cents(item.line_total),0)!==cents(after.sale.subtotal)){
    throw conflict('Sale revision line totals do not reconcile to the invoice subtotal.');
  }
  if(afterItemIds.size){
    const duplicateItems=(await client.query(
      'SELECT id FROM sale_items WHERE id=ANY($1::uuid[]) AND sale_id<>$2 LIMIT 1',
      [[...afterItemIds],saleId]
    )).rows;
    if(duplicateItems.length)throw conflict('Sale revision reuses a sale-item ID owned by another invoice.');
  }
  const afterPaymentIds=new Set();
  for (const payment of after.payments) {
    if (!payment?.id || afterPaymentIds.has(String(payment.id)) || String(payment.sale_id)!==saleId ||
        !Number.isFinite(Number(payment.amount)) || Number(payment.amount)<0 ||
        !String(payment.method||'').trim()) {
      throw conflict('Sale revision after-payment rows are invalid.');
    }
    afterPaymentIds.add(String(payment.id));
  }
  if(afterPaymentIds.size){
    const duplicatePayments=(await client.query(
      'SELECT id FROM payments WHERE id=ANY($1::uuid[]) AND sale_id<>$2 LIMIT 1',
      [[...afterPaymentIds],saleId]
    )).rows;
    if(duplicatePayments.length)throw conflict('Sale revision reuses a payment ID owned by another invoice.');
  }
  const afterGeneratedPaymentIds=new Set();
  for (const payment of after.generatedCustomerPayments) {
    if (!payment?.id || afterGeneratedPaymentIds.has(String(payment.id)) || !newCustomerId ||
        String(payment.source_sale_id)!==saleId || String(payment.customer_id)!==newCustomerId ||
        !Number.isFinite(Number(payment.amount)) || Number(payment.amount)<=0) {
      throw conflict('Sale revision generated debt-settlement rows are invalid.');
    }
    afterGeneratedPaymentIds.add(String(payment.id));
  }
  if(afterGeneratedPaymentIds.size){
    const duplicateGenerated=(await client.query(
      'SELECT id FROM customer_payments WHERE id=ANY($1::uuid[]) AND source_sale_id IS DISTINCT FROM $2 LIMIT 1',
      [[...afterGeneratedPaymentIds],saleId]
    )).rows;
    if(duplicateGenerated.length)throw conflict('Sale revision reuses a customer payment ID owned by another ledger payment.');
  }
  const afterLedgerPaymentIds=new Set(after.customerLedger.payments.map(row=>String(row.id)));
  if(afterLedgerPaymentIds.size!==after.customerLedger.payments.length ||
    after.customerLedger.payments.some(row=>!row?.id||!customerIds.includes(String(row.customer_id))||
      !Number.isFinite(Number(row.amount))||Number(row.amount)<=0) ||
    [...afterGeneratedPaymentIds].some(id=>!afterLedgerPaymentIds.has(id))) {
    throw conflict('Sale revision after-customer ledger payment rows are invalid.');
  }
  const paidRowsTotal = after.payments.reduce((sum,row)=>sum+cents(row.amount),0);
  if (paidRowsTotal !== cents(after.sale.paid)) {
    throw conflict('Sale revision payment rows do not reconcile to the paid invoice amount.');
  }
  const generatedTotal = after.generatedCustomerPayments.reduce((sum,row)=>sum+cents(row.amount),0);
  if (generatedTotal > Math.max(0,cents(after.sale.paid)-cents(after.sale.total))) {
    throw conflict('Sale revision debt settlement exceeds the invoice overpayment.');
  }
  const generatedIds = new Set(after.generatedCustomerPayments.map(row=>String(row.id)));
  const allocatedByPayment = new Map(),generatedAllocationKeys=new Set();
  for (const allocation of after.paymentAllocations) {
    const key=String(allocation.customer_payment_id),saleKey=String(allocation.sale_id),pair=key+':'+saleKey;
    if (!generatedIds.has(key) || !saleKey || !Number.isFinite(Number(allocation.amount)) ||
        Number(allocation.amount)<=0 || generatedAllocationKeys.has(pair)) {
      throw conflict('Sale revision contains an invalid debt allocation.');
    }
    generatedAllocationKeys.add(pair);
    allocatedByPayment.set(key,(allocatedByPayment.get(key)||0)+cents(allocation.amount));
  }
  for (const payment of after.generatedCustomerPayments) {
    if ((allocatedByPayment.get(String(payment.id))||0)>cents(payment.amount)) {
      throw conflict('Sale revision allocates more than the generated customer payment amount.');
    }
  }

  await client.query('DELETE FROM customer_payments WHERE source_sale_id=$1',[saleId]);
  await client.query('DELETE FROM payments WHERE sale_id=$1',[saleId]);
  await client.query('DELETE FROM sale_items WHERE sale_id=$1',[saleId]);

  await client.query(
    'UPDATE sales SET customer_id=$2,user_id=$3,payment_method=$4,subtotal=$5,discount=$6,total=$7,paid=$8,change_amount=$9,status=$10,updated_at=COALESCE($11,now()) WHERE id=$1',
    [saleId,newCustomerId,after.sale.user_id||null,after.sale.payment_method,after.sale.subtotal,after.sale.discount,
      after.sale.total,after.sale.paid,after.sale.change_amount,after.sale.status,after.sale.updated_at||null]
  );

  for (const item of after.items) {
    await client.query(
      'INSERT INTO sale_items(id,sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [item.id,saleId,item.product_id||null,item.product_name,item.barcode||null,item.unit_price,
        item.purchase_price,item.quantity,item.line_total,item.item_type||'product']
    );
  }
  for (const payment of after.payments) {
    await client.query(
      'INSERT INTO payments(id,sale_id,method,amount,user_id,created_at) VALUES($1,$2,$3,$4,$5,COALESCE($6,now()))',
      [payment.id,saleId,payment.method,Number(payment.amount),payment.user_id||null,payment.created_at||null]
    );
  }
  for (const payment of after.generatedCustomerPayments) {
    await client.query(
      'INSERT INTO customer_payments(id,customer_id,amount,note,user_id,source_sale_id,created_at) VALUES($1,$2,$3,$4,$5,$6,COALESCE($7,now()))',
      [payment.id,payment.customer_id,Number(payment.amount),payment.note||null,payment.user_id||null,saleId,payment.created_at||null]
    );
  }

  for (const productId of productIds) {
    const delta = (oldQuantities.get(productId)||0) - (newQuantities.get(productId)||0);
    if (delta === 0) continue;
    await client.query('UPDATE products SET current_stock=current_stock+$1,updated_at=now() WHERE id=$2',[delta/1000,productId]);
    await client.query(
      "INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note) VALUES($1,'EDIT_SYNC',$2,'sale',$3,'مزامنة تعديل فاتورة')",
      [productId,delta/1000,saleId]
    );
  }

  for (const customerId of customerIds) await rebalanceCustomerPaymentsTx(client,customerId);

  const afterGeneratedIds = after.generatedCustomerPayments.map(row=>row.id);
  const appliedAllocations = afterGeneratedIds.length
    ? (await client.query(
        'SELECT id,customer_payment_id,sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[]) ORDER BY customer_payment_id,sale_id',
        [afterGeneratedIds]
      )).rows
    : [];
  assertSnapshotRows(appliedAllocations,after.paymentAllocations,allocationFields,'Recomputed after-payment allocations');
  const afterLedgerPayments = customerIds.length
    ? (await client.query(
        'SELECT * FROM customer_payments WHERE customer_id=ANY($1::uuid[]) ORDER BY customer_id,created_at,id',[customerIds]
      )).rows
    : [];
  assertSnapshotRows(afterLedgerPayments,after.customerLedger.payments,generatedFields,'Recomputed after-customer ledger payments');
  const afterLedgerPaymentRowIds=afterLedgerPayments.map(row=>row.id);
  const afterLedgerAllocations=afterLedgerPaymentRowIds.length
    ? (await client.query(
        'SELECT id,customer_payment_id,sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[]) ORDER BY customer_payment_id,sale_id',
        [afterLedgerPaymentRowIds]
      )).rows
    : [];
  assertSnapshotRows(afterLedgerAllocations,after.customerLedger.allocations,allocationFields,'Recomputed after-customer ledger allocations');

  await client.query(
    'INSERT INTO sale_revisions(sale_id,revision_no,changed_by,reason,old_payload,new_payload) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
    [saleId,Number(revision.revisionNo),event.actor_user_id||after.sale.user_id||null,
      revision.reason||'Synchronized sale revision',JSON.stringify(before),JSON.stringify(after)]
  );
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
  const rawItems=payload.items;
  if(!ret?.id||!saleId||!Array.isArray(rawItems)||!rawItems.length)
    throw conflict('Return event is missing its stable return and item snapshots.');
  const groupedItems=new Map();
  for(const item of rawItems){
    if(!item?.saleItemId||!item.productId||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0)
      throw conflict('Return item payload is invalid.');
    const key=String(item.saleItemId);
    const prior=groupedItems.get(key);
    if(prior&&String(prior.productId)!==String(item.productId))
      throw conflict('Duplicate return item ID references different products.');
    if(prior){
      if(Number(prior.unitPrice)!==Number(item.unitPrice))
        throw conflict('Duplicate return item rows disagree on unit price.');
      prior.quantity+=Number(item.quantity);
      prior.lineTotal+=Number(item.lineTotal);
      prior.refundTotal+=Number(item.refundTotal);
    }else groupedItems.set(key,{...item,quantity:Number(item.quantity),lineTotal:Number(item.lineTotal),refundTotal:Number(item.refundTotal)});
  }
  const items=[...groupedItems.values()];
  const sale=(await client.query('SELECT * FROM sales WHERE id=$1 FOR UPDATE',[saleId])).rows[0];
  if(!sale) throw conflict('Return references a sale that has not arrived.');
  if(sale.status==='cancelled')throw conflict('Cannot apply a return to a cancelled sale.');
  const existing=(await client.query('SELECT id FROM returns WHERE id=$1 FOR UPDATE',[ret.id])).rows[0];
  if(existing) return;
  let returnRefundCents=0;
  for(const item of items) {
    if(!item.saleItemId||!item.productId||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0)
      throw conflict('Return item payload is invalid.');
    const sold=(await client.query('SELECT id,product_id,quantity,unit_price,item_type FROM sale_items WHERE id=$1 AND sale_id=$2 FOR UPDATE',[item.saleItemId,saleId])).rows[0];
    if(!sold||sold.item_type!=='product'||String(sold.product_id)!==String(item.productId))
      throw conflict('Return item does not match the original sale item.');
    if(Number(sold.unit_price)!==Number(item.unitPrice))
      throw conflict('Return item unit price does not match the original sale.');
    const prior=(await client.query('SELECT COALESCE(SUM(quantity),0) AS quantity FROM return_items WHERE sale_item_id=$1',[item.saleItemId])).rows[0];
    if(Number(prior.quantity)+Number(item.quantity)>Number(sold.quantity))
      throw conflict('Return quantity exceeds the remaining sold quantity.');
    if(!Number.isFinite(Number(item.lineTotal))||!Number.isFinite(Number(item.refundTotal))||
      Number(item.lineTotal)<0||Number(item.refundTotal)<0)
      throw conflict('Return item financial amounts are invalid.');
    returnRefundCents+=Math.round(Number(item.refundTotal)*100);
  }
  if(!Number.isFinite(Number(ret.total))||Math.round(Number(ret.total)*100)!==returnRefundCents)
    throw conflict('Return total does not reconcile with the return item refunds.');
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
    case 'sale.updated': return applySaleUpdated(client,event);
    case 'sale.cancelled': return applySaleCancelled(client,event);
    default: throw conflict(`Unsupported inbound event type: ${event.event_type}`);
  }
}

export async function processSyncInbox(batchSize=25, requestedStoreId=null) {
  const limit=Math.min(100,Math.max(1,Number(batchSize)||25));
  const identity=requestedStoreId
    ? {rows:[{store_id:String(requestedStoreId)}]}
    : await query('SELECT store_id FROM store_sync_identity WHERE singleton=TRUE LIMIT 1');
  const storeId=identity.rows[0]?.store_id;
  if(!storeId)throw new Error('Store sync identity is missing; refusing to process an unscoped inbox.');
  const blocker=(await query(`
    SELECT sequence,status FROM sync_inbox
    WHERE store_id=$1 AND status IN ('conflict','failed')
    ORDER BY sequence LIMIT 1
  `,[storeId])).rows[0]||null;
  const rows=(await query(`
    SELECT id FROM sync_inbox
    WHERE store_id=$3 AND status IN ('received','failed') AND next_attempt_at<=now()
      AND ($2::bigint IS NULL OR sequence<=$2::bigint)
    ORDER BY sequence
    LIMIT $1
  `,[limit,blocker?.sequence??null,storeId])).rows;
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
      const sqlState=String(error?.code||'');
      // Data/constraint violations are permanent payload conflicts, not
      // transient infrastructure failures that should retry forever.
      const isConflict=error?.syncConflict===true || Number(error?.statusCode)===409 ||
        sqlState.startsWith('22') || sqlState.startsWith('23');
      await query(`
        UPDATE sync_inbox SET status=$2::varchar,attempts=attempts+1,last_error=$3,
          next_attempt_at=CASE WHEN $2::varchar='failed'
            THEN now()+LEAST(3600,POWER(2,LEAST(attempts,10))::integer)*interval '1 second'
            ELSE next_attempt_at END
        WHERE id=$1 AND status IN ('received','failed')
      `,[row.id,isConflict?'conflict':'failed',message]);
      if(isConflict) conflicts++; else failed++;
      // Preserve relay order: an unresolved event blocks every later event.
      break;
    }
  }
  return {applied,conflicts,failed};
}
