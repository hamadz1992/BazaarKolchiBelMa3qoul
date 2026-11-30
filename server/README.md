# Bazaar API

API أولية لربط تطبيق POS مع PostgreSQL.

## تشغيل

1. انسخ `.env.example` إلى `.env` واضبط `DATABASE_URL`.
2. نفذ migration:

```bash
psql "$DATABASE_URL" -f database/migrations/001_initial_schema.sql
```

3. ثبّت اعتماديات المشروع:

```bash
npm install
```

4. شغّل API:

```bash
npm run api
```

## Endpoints الحالية

- `GET /api/health`
- `GET /api/products?search=`
- `GET /api/products/:id`
- `POST /api/products`
- `GET /api/customers?search=`
- `GET /api/sales?limit=100`
- `POST /api/sales`
- `POST /api/sales/:id/cancel`

## ملاحظات

هذه طبقة البيانات الأولى فقط. الواجهة الحالية لم تُربط بها بعد. ربط الواجهة سيتم بعد اختبار PostgreSQL وعمليات البيع/الإلغاء والمخزون.


## الوصول عن بُعد من الإنترنت

يمكن تشغيل هذا الكمبيوتر كخادم التطبيق نفسه؛ لا يلزم نقل قاعدة البيانات إلى Cloud.

- API يستمع افتراضيًا على `0.0.0.0:8787`، لذلك يمكن للراوتر/النفق الوصول إليه.
- للتشغيل المباشر عبر الإنترنت استخدم HTTPS، واضبط `TLS_KEY_FILE` و`TLS_CERT_FILE` معًا.
- لا يُنصح أبدًا بفتح `8787` مباشرة على الإنترنت بدون تشفير. بديل آمن هو VPN أو نفق HTTPS مثل Cloudflare Tunnel.
- بعد جعل الكمبيوتر متاحًا بعنوان HTTPS، يضع تطبيق Android عنوان `/api` الخاص بهذا الكمبيوتر في إعداد الاتصال البعيد.
- المصادقة الحالية تبقى مطلوبة؛ كل endpoint محمي بصلاحيات المستخدم، وتسجيل الدخول لديه حد للمحاولات الفاشلة.

مثال إعداد: `PUBLIC_BASE_URL=https://shop.example.com` ثم يكون عنوان API البعيد: `https://shop.example.com/api`.
