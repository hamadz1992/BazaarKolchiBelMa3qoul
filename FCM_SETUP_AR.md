# إشعارات المبيعات عبر Supabase وFirebase Cloud Messaging

## التصميم

- Android يحصل على رمز FCM من Firebase Messaging.
- بعد تسجيل الدخول السحابي، يسجل Android الرمز مباشرة في Edge Function باسم `payzina-fcm` باستخدام جلسة `payzina-sync-relay` الحالية.
- Edge Function تتحقق من جلسة المستخدم والجهاز والمتجر، ثم تحفظ الرمز في `cloud_mobile_push_tokens`.
- بعد نجاح حفظ فاتورة البيع في Windows، يرسل خادم Windows طلباً موقعاً بـ HMAC إلى `payzina-fcm`.
- Edge Function تستخدم Firebase HTTP v1 API لإرسال الإشعار. مفتاح Service Account لا يغادر Supabase.
- إرسال الإشعار غير حاجز لعملية البيع؛ فشل FCM لا يلغي البيع ولا يؤخر استجابة API.

## إعداد Supabase مرة واحدة

1. طبّق ترحيل `cloud_mobile_push_tokens` الموجود في `supabase/migrations`.
2. في Supabase Dashboard افتح **Edge Functions → Secrets**.
3. أضف السر `PAYZINA_FIREBASE_SERVICE_ACCOUNT_JSON` واجعل قيمته محتوى ملف Firebase Service Account JSON كاملاً.
4. أضف `PAYZINA_CLOUD_SYNC_SECRET` بالقيمة نفسها الموجودة في ملف `.env` لخادم Windows. هذا السر مستخدم مسبقاً لتوقيع مزامنة حسابات Windows.
5. انشر Edge Function `payzina-fcm` مع `verify_jwt=false`. الوظيفة تتحقق بنفسها من جلسات الهاتف أو توقيع HMAC لخادم Windows.

لا تضع ملف Service Account في Windows أو Android أو Git أو Installer. لا تضع `service_role` أو أي Supabase secret في تطبيق العميل.

## إعداد Windows

يجب أن يحتوي ملف `.env` لخادم Windows على:
- `SUPABASE_URL=https://sfkexloenuyjkofkrktl.supabase.co`
- `PAYZINA_CLOUD_SYNC_SECRET` بالقيمة نفسها المخزنة في Supabase Secrets.

لا يحتاج Windows إلى `FIREBASE_SERVICE_ACCOUNT_PATH` أو ملف JSON. لا تضف ملف Firebase إلى موارد Electron.

## Android

تسجيل رمز FCM يتم عبر جلسة Cloud الحالية المحفوظة في Android Keystore. لا يحتاج التطبيق إلى Firebase Service Account أو Supabase secret. خدمة استقبال FCM الحالية وقناة `bazaar_sales` تبقيان كما هما.

## التحقق

- سجل الدخول إلى Android مع اتصال الإنترنت وانتظر تسجيل رمز FCM.
- تحقق من ظهور سجل الجهاز في `cloud_mobile_push_tokens` دون عرض قيمة الرمز.
- نفّذ عملية بيع اختبارية من Windows مع اتصال الإنترنت.
- تحقق من وصول إشعار Android ومن أن فشل الإشعار لا يؤثر على حفظ البيع.
- اختبر أيضاً طلباً غير مصادق إلى الوظيفة ويجب أن يُرفض.

## ملاحظات

- إشعارات FCM تحتاج اتصال إنترنت؛ البيع المحلي offline يبقى يعمل، ولا يمكن تسليم إشعار فوري أثناء انقطاع الإنترنت.
- جدول `mobile_push_tokens` المحلي القديم لا يدخل في مسار Supabase الجديد، لكنه لم يُحذف من قاعدة Windows في هذه المرحلة.
- لا تلغِ Firebase Service Account القديم قبل التأكد من نجاح المسار الجديد. بعد الانتقال، ألغِ المفتاح القديم من Google Cloud إذا سبق تضمينه في أي نسخة موزعة.


> للتوافق أثناء الانتقال، تقرأ الدوال الجديدة أسماء الأسرار القديمة أيضاً. أضف الاسمين الجديدين بالقيم نفسها قبل حذف الأسرار القديمة، ولا تحذف القديم حتى تنتهي من تحديث كل نسخ Windows وAndroid.
