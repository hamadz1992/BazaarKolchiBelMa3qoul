# إعداد المصادقة السحابية ومزامنة حسابات Windows

## المتطلبات
- Windows PostgreSQL يبقى المصدر الأصلي لحسابات المستخدمين.
- Supabase يستقبل تجزئات scrypt فقط، وحالة الحساب والأدوار والصلاحيات.
- لا تضع service_role أو مفتاح مزامنة الحسابات في تطبيق Android أو GitHub.

## إعداد سر المزامنة

في نسخة Windows المثبتة، ملف إعدادات الخادم موجود في:
`%APPDATA%\bazaar-kolchi-belma3qoul\.env`

افتحه محلياً باستخدام Notepad، وتأكد من وجود السطرين التاليين:
```dotenv
SUPABASE_URL=https://sfkexloenuyjkofkrktl.supabase.co
BAZAAR_CLOUD_SYNC_SECRET=
```
ضع في `BAZAAR_CLOUD_SYNC_SECRET` نفس السر الموجود حالياً في Supabase Edge Function. إذا لم يكن السر مهيأً هناك بعد، أنشئ قيمة عشوائية جديدة واتبع الخطوات التالية لوضع القيمة نفسها في الجهتين. لا ترسل السر إلى أي شخص ولا تضعه في Git.

1. أنشئ قيمة عشوائية محلياً في PowerShell:
   ```powershell
   $bytes = New-Object byte[] 32
   [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
   $secret = [Convert]::ToBase64String($bytes)
   $secret
   ```
2. ضع القيمة نفسها في ملف `.env` الخاص بخادم Windows تحت `BAZAAR_CLOUD_SYNC_SECRET`.
3. أضف القيمة نفسها في Supabase Dashboard ضمن أسرار Edge Functions بالاسم `BAZAAR_CLOUD_SYNC_SECRET`.
4. تأكد من وجود `SUPABASE_URL=https://sfkexloenuyjkofkrktl.supabase.co` في بيئة خادم Windows.
5. أعد تشغيل خادم Windows. سيحاول مزامنة الحسابات عند بدء التشغيل، ويمكن لمدير لديه `users.manage` تشغيل `POST /api/cloud/accounts/sync` يدوياً.

## سلوك المزامنة
- يرسل الخادم معرف المستخدم واسم المستخدم والاسم المعروض وتجزئة scrypt وحالة الحساب ومصفوفتي الأدوار والصلاحيات.
- يوقع Windows جسم الطلب بـ HMAC-SHA256 مع طابع زمني؛ ترفض Supabase التوقيعات الأقدم من خمس دقائق.
- لا يتم إرسال كلمات المرور الأصلية.
- تُبطل جلسات المستخدم السحابية عندما تتغير كلمة مروره أو حالته أو صلاحياته/أدواره.
- عند فشل المزامنة، تبقى قاعدة Windows هي المصدر الأصلي ولا تُحذف الحسابات السحابية تلقائياً.

## Android
يسجل الهاتف الدخول إلى `mobile-sync-relay` باسم المستخدم وكلمة المرور فقط. تُحفظ رموز الجلسة مشفرة بمفتاح Android Keystore، وترتبط الجلسة بمعرّف الجهاز والمتجر. لا يصبح الدخول السحابي قابلاً للاستخدام حتى تتم مزامنة الحسابات وإعداد السر في الجهتين.
