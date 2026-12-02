# Bazaar Kolchi Bel Ma3qoul

نظام نقاط بيع وإدارة متجر لسطح المكتب على Windows.

## مصدر البيانات

PostgreSQL هو **المصدر الوحيد للحقيقة** للبيانات التشغيلية:
- المنتجات والمخزون
- العملاء والديون والدفعات
- الفواتير والمدفوعات والمرتجعات
- المصاريف والصندوق
- المستخدمون والصلاحيات
- إعدادات المتجر التشغيلية
- التقارير

`localStorage` لا يستخدم لتخزين البيانات التشغيلية. يُستخدم فقط لأغراض الجلسة/تفضيلات الواجهة غير المالية.

## التشغيل

أنشئ `.env` محليًا من `.env.example`:

```powershell
Copy-Item .env.example .env
```

ثم ضع `DATABASE_URL`. عند أول تشغيل فقط، يُستخدم `ADMIN_PASSWORD` لإنشاء حساب المدير، ويجب أن يتكون من 6 أرقام. بعد إنشاء الحساب لا يُعاد ضبط كلمة المرور تلقائيًا عند إعادة تشغيل الخادم.

التثبيت:

```powershell
npm install
```

قاعدة البيانات:

```powershell
npm run db:migrate
```

فحص الأمان:

```powershell
npm run test:security
npm run check
```

الاختبارات المالية التكاملية (تحتاج PostgreSQL اختبارية عبر `TEST_DATABASE_URL`):

```powershell
npm run test:financial
```

أو:

```powershell
npm test
```

البناء:

```powershell
npm run build
```

تشغيل سطح المكتب:

```powershell
npm run desktop
```

## الاختبارات المالية

تشمل مجموعة الاختبارات:
- البيع مع دفعة جزئية
- دفعة العميل وإعادة توزيع `customer_payment_allocations`
- المرتجع الجزئي وتحديث الدين
- إلغاء الفاتورة وإرجاع المخزون
- ربط حركة البيع بجلسة الصندوق
- التسوية التاريخية عند غياب جلسة مفتوحة
- تعارض بيعين متزامنين على مخزون مقدارُه 1

شغّل الاختبارات على قاعدة بيانات مخصصة للاختبار فقط.

## الأمان

- Electron sandbox + contextIsolation
- `nodeIntegration: false`
- CSP وCORS allowlist
- Rate limiting لمحاولات تسجيل الدخول
- لا يتم شحن `.env`
- لا توجد migration إنتاجية تحذف الفواتير تلقائيًا
- فحص أمني آلي قبل البناء

## البنية

```text
src/                  واجهة React
src/pos/components/   مكونات POS
src/pos/hooks/        Hooks خاصة بـPOS
server/               API وطبقة PostgreSQL
database/migrations/  Migrations إنتاجية
tests/                اختبارات تكامل مالية
scripts/              فحوصات وأدوات البناء
docs/                 التوثيق التشغيلي والمعماري
electron/             Main/Preload/سطح المكتب
```

## ملاحظات البيانات

لا تستخدم أي أدوات import/reset القديمة في التشغيل. أي استيراد أو تنظيف تاريخي يجب أن يكون إجراءً منفصلًا ومدروسًا خارج مسار الإنتاج.


## Architecture rule

PostgreSQL is the only runtime source of truth for operational data. LocalStorage is limited to explicitly documented session and UI preferences. Legacy LocalStorage import/reset tooling is not part of production.


## تطبيق الهاتف

مجلد `mobile/` هو PWA مرتبط بنفس API وقاعدة PostgreSQL. يدعم:
- تسجيل الدخول بنفس المستخدمين والصلاحيات.
- البيع والعملاء والدفعات والمخزون والمصاريف.
- العمل Offline عبر IndexedDB مع طابور مزامنة.
- مزامنة تلقائية عند عودة الاتصال.
- منع تكرار العمليات عبر `deviceId + operationId`.

تشغيل خادم الهاتف المحلي:
```powershell
npm run mobile:serve
```

للوصول من الهاتف على الشبكة المحلية، اجعل `CORS_ORIGIN` في `.env` يتضمن أصل التطبيق الذي ستستخدمه.


### Password policy
Application user passwords and `ADMIN_PASSWORD` are exactly 6 digits.


## 0.3.1 Integrity Hardening

This release keeps the existing 6-digit password policy and strengthens runtime integrity: `/api/sync` now performs idempotency locking and the business write in one PostgreSQL transaction, cash sessions are database-enforced as single-open, and the admin bootstrap secret is no longer used to overwrite an existing password. Additional integration/static tests cover these controls.

Electron remains pinned to `43.2.0` in this release to avoid changing the dependency lockfile without a validated package installation.

## الاتصال البعيد الآمن

برنامج سطح المكتب هو **المصدر الرئيسي للبيانات**. للاتصال من Android خارج الشبكة المحلية، لا تفتح المنفذ 8787 مباشرة على الإنترنت. الإصدار الحالي يدعم Cloudflare Tunnel اختياريًا ومشفرًا، بحيث يبقى API وقاعدة PostgreSQL على الكمبيوتر.

الإعداد مرة واحدة على كمبيوتر المحل:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-cloudflare-tunnel.ps1
```

بعد إنشاء Tunnel دائم في Cloudflare، ضع في `.env`:

```text
CLOUDFLARED_PATH=C:\ProgramData\BazaarKolchiBelMa3qoul\cloudflared.exe
CLOUDFLARE_TUNNEL_TOKEN=...
PUBLIC_BASE_URL=https://your-hostname.example.com
```

عند تشغيل البرنامج يبدأ الـTunnel تلقائيًا إذا كان Token موجودًا. إذا لم يوجد، يستمر البرنامج طبيعيًا على Local/Wi-Fi ولا يفتح أي منفذ إضافي.

> لا تستخدم Quick Tunnel للإنتاج؛ استخدم Named Tunnel بعنوان ثابت حتى يمكن لتطبيق Android حفظ عنوان الكمبيوتر بشكل دائم.

## الاتصال البعيد عبر Cloudflare Tunnel

الكمبيوتر هو الـServer وقاعدة البيانات تبقى محليًا. لا يتم فتح المنفذ 8787 مباشرة للإنترنت.

بعد تثبيت البرنامج وإعداد PostgreSQL، نفّذ مرة واحدة:

```powershell
npm run remote:quick
```

سيطلب تسجيل الدخول إلى Cloudflare، ثم اسم Tunnel واسم HTTPS ضمن نطاق تملكه وتديره في Cloudflare. بعد نجاح الإعداد يُحفظ الإعداد في `%ProgramData%\\BazaarKolchiBelMa3qoul`، ويبدأ Tunnel تلقائيًا مع البرنامج.

عنوان API البعيد يصبح:

`https://HOSTNAME/api`

تحتاج نسخة Android إلى استخدام هذا العنوان للاتصال البعيد. Local وWi-Fi لا يتغيران.


### GitHub cloud rendezvous credential
Run `npm run github:setup` once on Windows. The PAT is stored using Windows DPAPI and read automatically by the desktop tunnel publisher.
