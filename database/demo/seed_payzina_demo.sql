-- PayZina demo seed. LOCAL DATABASE ONLY. Stop desktop/mobile sync before running.
-- Preserves existing users, roles, permissions, cloud identity and store settings.
-- Fixed UUIDs and an upfront guard prevent accidental duplicate seeding.
BEGIN;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM products WHERE id='40000000-0000-4000-8000-000000000001'::uuid)
 OR EXISTS(SELECT 1 FROM sales WHERE invoice_number='PZ-DEMO-0001') THEN
  RAISE EXCEPTION 'PayZina demo seed already exists; refusing to run twice.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM users WHERE active=TRUE) THEN
  RAISE EXCEPTION 'No active user; cannot create demo invoices.';
 END IF;
 IF to_regclass('public.product_barcodes') IS NULL OR to_regclass('public.customer_payments') IS NULL
 OR to_regclass('public.supplier_debts') IS NULL OR to_regclass('public.customer_payment_allocations') IS NULL THEN
  RAISE EXCEPTION 'Migrations incomplete; apply all database migrations first.';
 END IF;
END $$;
INSERT INTO categories(name,active) VALUES ('مواد غذائية'),('مشروبات'),('منظفات'),('عناية شخصية'),('أدوات منزلية'),('قرطاسية'),('إلكترونيات'),('حلويات')
ON CONFLICT(name) DO UPDATE SET active=TRUE;
INSERT INTO units(name,symbol,active) VALUES ('قطعة','قطعة',TRUE),('كيلوغرام','كغ',TRUE),('لتر','ل',TRUE),('علبة','علبة',TRUE)
ON CONFLICT(name) DO UPDATE SET active=TRUE;
INSERT INTO customers(id,name,phone,address,note,is_default,active) VALUES
('30000000-0000-4000-8000-000000000001','PayZina - أحمد بن صالح','0550100000','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000002','PayZina - فاطمة بوزيان','0550100001','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000003','PayZina - محمد قادري','0550100002','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000004','PayZina - سميرة عمار','0550100003','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000005','PayZina - يوسف رحماني','0550100004','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000006','PayZina - ليلى شريف','0550100005','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000007','PayZina - عبدالقادر منصوري','0550100006','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000008','PayZina - نوال بلقاسم','0550100007','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000009','PayZina - مراد عيساوي','0550100008','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE),
('30000000-0000-4000-8000-000000000010','PayZina - مريم بوخاري','0550100009','غرداية - الجزائر','عميل تجريبي لعرض سجل المبيعات والديون',FALSE,TRUE)
ON CONFLICT(id) DO NOTHING;
INSERT INTO suppliers(id,name,phone,active,created_by)
SELECT ('90000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'PayZina - مورد تجريبي '||n,'0660'||lpad(n::text,6,'0'),TRUE,
(SELECT id FROM users WHERE active=TRUE ORDER BY created_at,id LIMIT 1)
FROM generate_series(1,5)n ON CONFLICT(id) DO NOTHING;
INSERT INTO supplier_debts(id,supplier_id,amount,note,user_id)
SELECT ('a0000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,('90000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
8500+n*1250,'دين افتتاحي تجريبي - PayZina',(SELECT id FROM users WHERE active=TRUE ORDER BY created_at,id LIMIT 1)
FROM generate_series(1,5)n ON CONFLICT(id) DO NOTHING;
INSERT INTO supplier_payments(id,supplier_id,amount,note,user_id)
SELECT ('a1000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,('90000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
1000,'تسديد جزئي تجريبي - PayZina',(SELECT id FROM users WHERE active=TRUE ORDER BY created_at,id LIMIT 1)
FROM generate_series(1,3)n ON CONFLICT(id) DO NOTHING;
INSERT INTO products(id,barcode,name,category_id,unit_id,purchase_price,sale_price,current_stock,minimum_stock,active)
VALUES
('40000000-0000-4000-8000-000000000001','6299000000001','PayZina - ماء معدني 1.5 لتر',(SELECT id FROM categories WHERE name='مشروبات'),(SELECT id FROM units WHERE name='لتر'),35,50,60,10,TRUE),
('40000000-0000-4000-8000-000000000002','6299000000002','PayZina - ماء معدني 0.5 لتر',(SELECT id FROM categories WHERE name='مشروبات'),(SELECT id FROM units WHERE name='لتر'),20,30,80,15,TRUE),
('40000000-0000-4000-8000-000000000003','6299000000003','PayZina - عصير برتقال 1 لتر',(SELECT id FROM categories WHERE name='مشروبات'),(SELECT id FROM units WHERE name='لتر'),90,120,35,8,TRUE),
('40000000-0000-4000-8000-000000000004','6299000000004','PayZina - مشروب غازي 1 لتر',(SELECT id FROM categories WHERE name='مشروبات'),(SELECT id FROM units WHERE name='لتر'),85,110,40,8,TRUE),
('40000000-0000-4000-8000-000000000005','6299000000005','PayZina - قهوة مطحونة 250غ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='علبة'),280,350,24,5,TRUE),
('40000000-0000-4000-8000-000000000006','6299000000006','PayZina - شاي أخضر 200غ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='علبة'),190,250,20,5,TRUE),
('40000000-0000-4000-8000-000000000007','6299000000007','PayZina - سكر أبيض 1كغ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='كيلوغرام'),85,100,70,10,TRUE),
('40000000-0000-4000-8000-000000000008','6299000000008','PayZina - فرينة 1كغ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='كيلوغرام'),65,80,65,10,TRUE),
('40000000-0000-4000-8000-000000000009','6299000000009','PayZina - أرز 1كغ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='كيلوغرام'),150,185,40,8,TRUE),
('40000000-0000-4000-8000-000000000010','6299000000010','PayZina - عجائن 500غ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='علبة'),75,95,55,10,TRUE),
('40000000-0000-4000-8000-000000000011','6299000000011','PayZina - زيت مائدة 1 لتر',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='لتر'),125,150,50,10,TRUE),
('40000000-0000-4000-8000-000000000012','6299000000012','PayZina - حليب طويل الأمد 1ل',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='لتر'),105,125,40,8,TRUE),
('40000000-0000-4000-8000-000000000013','6299000000013','PayZina - طماطم مصبرة 400غ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='علبة'),95,120,30,6,TRUE),
('40000000-0000-4000-8000-000000000014','6299000000014','PayZina - تونة 160غ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='علبة'),135,170,28,6,TRUE),
('40000000-0000-4000-8000-000000000015','6299000000015','PayZina - عدس 1كغ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='كيلوغرام'),180,220,22,5,TRUE),
('40000000-0000-4000-8000-000000000016','6299000000016','PayZina - حمص 1كغ',(SELECT id FROM categories WHERE name='مواد غذائية'),(SELECT id FROM units WHERE name='كيلوغرام'),190,235,20,5,TRUE),
('40000000-0000-4000-8000-000000000017','6299000000017','PayZina - بسكويت شوكولاتة',(SELECT id FROM categories WHERE name='حلويات'),(SELECT id FROM units WHERE name='قطعة'),25,40,100,20,TRUE),
('40000000-0000-4000-8000-000000000018','6299000000018','PayZina - شوكولاتة بالحليب',(SELECT id FROM categories WHERE name='حلويات'),(SELECT id FROM units WHERE name='قطعة'),70,95,45,10,TRUE),
('40000000-0000-4000-8000-000000000019','6299000000019','PayZina - حلوى مغلفة',(SELECT id FROM categories WHERE name='حلويات'),(SELECT id FROM units WHERE name='قطعة'),10,15,150,30,TRUE),
('40000000-0000-4000-8000-000000000020','6299000000020','PayZina - رقائق بطاطا',(SELECT id FROM categories WHERE name='حلويات'),(SELECT id FROM units WHERE name='قطعة'),45,60,60,12,TRUE),
('40000000-0000-4000-8000-000000000021','6299000000021','PayZina - سائل غسل الأواني 1ل',(SELECT id FROM categories WHERE name='منظفات'),(SELECT id FROM units WHERE name='لتر'),160,210,25,5,TRUE),
('40000000-0000-4000-8000-000000000022','6299000000022','PayZina - مسحوق غسيل 2كغ',(SELECT id FROM categories WHERE name='منظفات'),(SELECT id FROM units WHERE name='علبة'),420,520,18,4,TRUE),
('40000000-0000-4000-8000-000000000023','6299000000023','PayZina - ماء جافيل 1ل',(SELECT id FROM categories WHERE name='منظفات'),(SELECT id FROM units WHERE name='لتر'),75,100,35,8,TRUE),
('40000000-0000-4000-8000-000000000024','6299000000024','PayZina - منظف أرضيات 1ل',(SELECT id FROM categories WHERE name='منظفات'),(SELECT id FROM units WHERE name='لتر'),180,230,20,5,TRUE),
('40000000-0000-4000-8000-000000000025','6299000000025','PayZina - صابون غسيل',(SELECT id FROM categories WHERE name='منظفات'),(SELECT id FROM units WHERE name='قطعة'),45,60,55,10,TRUE),
('40000000-0000-4000-8000-000000000026','6299000000026','PayZina - شامبو 400مل',(SELECT id FROM categories WHERE name='عناية شخصية'),(SELECT id FROM units WHERE name='قطعة'),260,330,20,5,TRUE),
('40000000-0000-4000-8000-000000000027','6299000000027','PayZina - معجون أسنان',(SELECT id FROM categories WHERE name='عناية شخصية'),(SELECT id FROM units WHERE name='قطعة'),145,190,30,6,TRUE),
('40000000-0000-4000-8000-000000000028','6299000000028','PayZina - فرشاة أسنان',(SELECT id FROM categories WHERE name='عناية شخصية'),(SELECT id FROM units WHERE name='قطعة'),90,120,35,8,TRUE),
('40000000-0000-4000-8000-000000000029','6299000000029','PayZina - صابون اليدين',(SELECT id FROM categories WHERE name='عناية شخصية'),(SELECT id FROM units WHERE name='قطعة'),55,75,50,10,TRUE),
('40000000-0000-4000-8000-000000000030','6299000000030','PayZina - مناديل ورقية',(SELECT id FROM categories WHERE name='عناية شخصية'),(SELECT id FROM units WHERE name='علبة'),80,110,45,10,TRUE),
('40000000-0000-4000-8000-000000000031','6299000000031','PayZina - مصباح LED',(SELECT id FROM categories WHERE name='إلكترونيات'),(SELECT id FROM units WHERE name='قطعة'),180,240,25,5,TRUE),
('40000000-0000-4000-8000-000000000032','6299000000032','PayZina - بطاريات AA (زوج)',(SELECT id FROM categories WHERE name='إلكترونيات'),(SELECT id FROM units WHERE name='علبة'),110,150,30,6,TRUE),
('40000000-0000-4000-8000-000000000033','6299000000033','PayZina - شاحن USB',(SELECT id FROM categories WHERE name='إلكترونيات'),(SELECT id FROM units WHERE name='قطعة'),450,590,15,3,TRUE),
('40000000-0000-4000-8000-000000000034','6299000000034','PayZina - كابل USB-C',(SELECT id FROM categories WHERE name='إلكترونيات'),(SELECT id FROM units WHERE name='قطعة'),220,290,22,5,TRUE),
('40000000-0000-4000-8000-000000000035','6299000000035','PayZina - سماعات سلكية',(SELECT id FROM categories WHERE name='إلكترونيات'),(SELECT id FROM units WHERE name='قطعة'),350,450,16,4,TRUE),
('40000000-0000-4000-8000-000000000036','6299000000036','PayZina - كوب زجاجي',(SELECT id FROM categories WHERE name='أدوات منزلية'),(SELECT id FROM units WHERE name='قطعة'),120,160,30,6,TRUE),
('40000000-0000-4000-8000-000000000037','6299000000037','PayZina - صحن مسطح',(SELECT id FROM categories WHERE name='أدوات منزلية'),(SELECT id FROM units WHERE name='قطعة'),140,185,25,5,TRUE),
('40000000-0000-4000-8000-000000000038','6299000000038','PayZina - ملعقة ستانلس',(SELECT id FROM categories WHERE name='أدوات منزلية'),(SELECT id FROM units WHERE name='قطعة'),45,65,60,12,TRUE),
('40000000-0000-4000-8000-000000000039','6299000000039','PayZina - علبة حفظ الطعام',(SELECT id FROM categories WHERE name='أدوات منزلية'),(SELECT id FROM units WHERE name='قطعة'),190,250,20,4,TRUE),
('40000000-0000-4000-8000-000000000040','6299000000040','PayZina - إسفنجة تنظيف',(SELECT id FROM categories WHERE name='أدوات منزلية'),(SELECT id FROM units WHERE name='قطعة'),25,35,80,15,TRUE),
('40000000-0000-4000-8000-000000000041','6299000000041','PayZina - دفتر 96 ورقة',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),90,120,40,8,TRUE),
('40000000-0000-4000-8000-000000000042','6299000000042','PayZina - قلم أزرق',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),18,25,120,20,TRUE),
('40000000-0000-4000-8000-000000000043','6299000000043','PayZina - قلم أحمر',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),18,25,80,15,TRUE),
('40000000-0000-4000-8000-000000000044','6299000000044','PayZina - قلم رصاص',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),15,20,100,20,TRUE),
('40000000-0000-4000-8000-000000000045','6299000000045','PayZina - ممحاة',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),12,18,90,15,TRUE),
('40000000-0000-4000-8000-000000000046','6299000000046','PayZina - مسطرة 20سم',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),25,35,55,10,TRUE),
('40000000-0000-4000-8000-000000000047','6299000000047','PayZina - لاصق شفاف',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),35,50,45,8,TRUE),
('40000000-0000-4000-8000-000000000048','6299000000048','PayZina - ملف بلاستيكي',(SELECT id FROM categories WHERE name='قرطاسية'),(SELECT id FROM units WHERE name='قطعة'),20,30,70,12,TRUE),
('40000000-0000-4000-8000-000000000049','6299000000049','PayZina - مناديل مطبخ',(SELECT id FROM categories WHERE name='أدوات منزلية'),(SELECT id FROM units WHERE name='علبة'),95,125,35,8,TRUE),
('40000000-0000-4000-8000-000000000050','6299000000050','PayZina - أكياس قمامة',(SELECT id FROM categories WHERE name='أدوات منزلية'),(SELECT id FROM units WHERE name='علبة'),80,110,40,8,TRUE);
INSERT INTO stock_movements(id,product_id,type,quantity,reference_type,note,user_id)
SELECT ('80000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
('40000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'OPENING',p.current_stock,'demo_seed',
'رصيد افتتاحي تجريبي PayZina',(SELECT id FROM users WHERE active=TRUE ORDER BY created_at,id LIMIT 1)
FROM generate_series(1,50)n JOIN products p ON p.id=('40000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
ON CONFLICT(id) DO NOTHING;
DO $$
DECLARE i INTEGER; j INTEGER; pid UUID; sid UUID; uid UUID; cid UUID; qty NUMERIC(14,3);
 price NUMERIC(14,2); subtotal NUMERIC(14,2); paid_amount NUMERIC(14,2); method TEXT; p RECORD; line NUMERIC(14,2);
BEGIN
 SELECT id INTO uid FROM users WHERE active=TRUE ORDER BY created_at,id LIMIT 1;
 FOR i IN 1..10 LOOP
  sid:=('50000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
  cid:=('30000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
  subtotal:=0;
  FOR j IN 1..3 LOOP
   pid:=('40000000-0000-4000-8000-'||lpad((((i*3+j-1)%50)+1)::text,12,'0'))::uuid;
   SELECT sale_price INTO price FROM products WHERE id=pid;
   qty:=1+((i+j)%2); subtotal:=subtotal+round(price*qty,2);
  END LOOP;
  paid_amount:=CASE WHEN i%2=0 THEN subtotal ELSE round(subtotal*0.40,2) END;
  method:=CASE WHEN i%3=0 THEN 'transfer' WHEN i%3=1 THEN 'cash' ELSE 'card' END;
  INSERT INTO sales(id,invoice_number,customer_id,user_id,created_at,payment_method,subtotal,discount,total,paid,change_amount,status)
  VALUES(sid,'PZ-DEMO-'||lpad(i::text,4,'0'),cid,uid,now()-((11-i)||' days')::interval,method,subtotal,0,subtotal,paid_amount,0,'completed');
  FOR j IN 1..3 LOOP
   pid:=('40000000-0000-4000-8000-'||lpad((((i*3+j-1)%50)+1)::text,12,'0'))::uuid;
   SELECT name,barcode,sale_price,purchase_price INTO p FROM products WHERE id=pid;
   qty:=1+((i+j)%2); line:=round(p.sale_price*qty,2);
   INSERT INTO sale_items(id,sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type)
   VALUES(('60000000-0000-4000-8000-'||lpad(((i-1)*3+j)::text,12,'0'))::uuid,sid,pid,p.name,p.barcode,p.sale_price,p.purchase_price,qty,line,'product');
   UPDATE products SET current_stock=current_stock-qty,updated_at=now() WHERE id=pid;
   INSERT INTO stock_movements(id,product_id,type,quantity,reference_type,reference_id,note,user_id)
   VALUES(('81000000-0000-4000-8000-'||lpad(((i-1)*3+j)::text,12,'0'))::uuid,pid,'SALE',-qty,'sale',sid,'بيع تجريبي PayZina',uid);
  END LOOP;
  IF paid_amount>0 THEN
   INSERT INTO payments(id,sale_id,method,amount,user_id)
   VALUES(('70000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,sid,method,paid_amount,uid);
  END IF;
 END LOOP;
END $$;
INSERT INTO customer_payments(id,customer_id,amount,note,user_id)
SELECT ('b0000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,250,'تسديد جزئي تجريبي لدين PayZina',
(SELECT id FROM users WHERE active=TRUE ORDER BY created_at,id LIMIT 1)
FROM (VALUES(1),(3),(5),(7),(9))v(n) ON CONFLICT(id) DO NOTHING;
INSERT INTO customer_payment_allocations(customer_payment_id,sale_id,amount)
SELECT cp.id,s.id,LEAST(cp.amount,GREATEST(s.total-s.paid,0))
FROM customer_payments cp JOIN sales s ON s.customer_id=cp.customer_id AND s.status='completed'
WHERE cp.id IN ('b0000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000003',
'b0000000-0000-4000-8000-000000000005','b0000000-0000-4000-8000-000000000007','b0000000-0000-4000-8000-000000000009')
AND s.id=(SELECT s2.id FROM sales s2 WHERE s2.customer_id=cp.customer_id AND s2.status='completed' AND s2.total>s2.paid ORDER BY s2.created_at,s2.id LIMIT 1)
ON CONFLICT(customer_payment_id,sale_id) DO NOTHING;
COMMIT;
SELECT 'products' table_name,count(*) total FROM products WHERE id BETWEEN '40000000-0000-4000-8000-000000000001'::uuid AND '40000000-0000-4000-8000-000000000050'::uuid
UNION ALL SELECT 'categories',count(*) FROM categories WHERE name IN ('مواد غذائية','مشروبات','منظفات','عناية شخصية','أدوات منزلية','قرطاسية','إلكترونيات','حلويات')
UNION ALL SELECT 'customers',count(*) FROM customers WHERE id BETWEEN '30000000-0000-4000-8000-000000000001'::uuid AND '30000000-0000-4000-8000-000000000010'::uuid
UNION ALL SELECT 'suppliers',count(*) FROM suppliers WHERE id BETWEEN '90000000-0000-4000-8000-000000000001'::uuid AND '90000000-0000-4000-8000-000000000005'::uuid
UNION ALL SELECT 'sales_invoices',count(*) FROM sales WHERE invoice_number LIKE 'PZ-DEMO-%'
UNION ALL SELECT 'customer_debt_payments',count(*) FROM customer_payments WHERE id::text LIKE 'b0000000-0000-4000-8000-%'
UNION ALL SELECT 'supplier_debts',count(*) FROM supplier_debts WHERE id::text LIKE 'a0000000-0000-4000-8000-%';
