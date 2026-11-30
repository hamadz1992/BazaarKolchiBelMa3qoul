BEGIN;

-- Keep the permission catalog as the single source of truth for the API and UI.
INSERT INTO permissions(code, description) VALUES
  ('sales.update','تعديل فاتورة'),
  ('customers.create','إضافة عميل'),
  ('customers.update','تعديل عميل'),
  ('customers.payment','تسجيل دفعة عميل'),
  ('expenses.view','عرض المصاريف'),
  ('expenses.create','إضافة مصروف'),
  ('expenses.delete','إلغاء مصروف'),
  ('cash.view','عرض الصندوق'),
  ('cash.open','فتح الصندوق'),
  ('cash.movement','إضافة حركة للصندوق'),
  ('cash.close','إغلاق الصندوق'),
  ('backup.manage','إدارة النسخ الاحتياطي'),
  ('settings.manage','إدارة إعدادات المتجر')
ON CONFLICT (code) DO UPDATE SET description=EXCLUDED.description;

-- The manager keeps full access to every permission, including permissions
-- introduced by future migrations. Existing grants are preserved.
INSERT INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.name='مدير'
ON CONFLICT DO NOTHING;

-- Operational employee profile: sales, stock, customers, reports and cash.
INSERT INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id
FROM roles r JOIN permissions p ON p.code IN (
  'products.view','products.create','products.update',
  'sales.view','sales.create','sales.update','sales.cancel','sales.return',
  'inventory.view','inventory.adjust','reports.view',
  'customers.view','customers.create','customers.update','customers.payment',
  'expenses.view','expenses.create',
  'cash.view','cash.open','cash.movement','cash.close'
)
WHERE r.name='موظف'
ON CONFLICT DO NOTHING;

-- Seller profile: POS, customer operations and read-only inventory/product access.
INSERT INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id
FROM roles r JOIN permissions p ON p.code IN (
  'products.view',
  'sales.view','sales.create',
  'inventory.view',
  'customers.view','customers.create','customers.payment',
  'cash.view','cash.open','cash.movement'
)
WHERE r.name='بائع'
ON CONFLICT DO NOTHING;

COMMIT;
