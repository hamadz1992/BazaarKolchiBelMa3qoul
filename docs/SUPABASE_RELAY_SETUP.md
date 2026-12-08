# إعداد Supabase Relay

Supabase في هذا المشروع وسيط مزامنة فقط؛ PostgreSQL المحلي على كمبيوتر المتجر يبقى مصدر الحقيقة.

## سبب خطأ `PGRST202`

إذا ظهر:

`Could not find the function public.append_sync_event`

فإن Windows وصل إلى Supabase، لكن PostgREST لم يجد RPC المطابقة. في فرع `feature/supabase-sync-engine` تُنشأ الدالة بواسطة:

1. `supabase/migrations/202612080001_sync_events.sql`
2. `supabase/migrations/202612080002_relay_sequence_rpc.sql`

وجود الملفين في GitHub لا يعني أنهما طُبّقا على مشروع Supabase.

## التحقق الآمن

افتح SQL Editor في مشروع Supabase الصحيح ونفّذ استعلام القراءة التالي:

```sql
SELECT
  to_regclass('public.sync_events') AS sync_events_table,
  to_regclass('public.sync_store_sequences') AS sequence_table,
  to_regprocedure(
    'public.append_sync_event(uuid,character varying,character varying,character varying,character varying,character varying,integer,bigint,jsonb,uuid,timestamp with time zone)'
  ) AS append_sync_event_function;
```

إذا كانت `append_sync_event_function` تساوي `NULL`، فالدالة غير موجودة بالتوقيع الذي يحتاجه التطبيق.

## تطبيق الترحيلات عند غيابها

في SQL Editor، راجع ثم نفّذ محتوى الملفين بالترتيب، كل ملف كاملاً:

- `supabase/migrations/202612080001_sync_events.sql`
- `supabase/migrations/202612080002_relay_sequence_rpc.sql`

لا تنفّذ ترحيلات قاعدة بيانات Windows المحلية على Supabase. لا تحذف الجداول ولا تعِد إنشاءها، ولا تغيّر بيانات المتجر. الترحيل الثاني ينشئ دالة RPC ويمنح تنفيذها إلى `service_role` فقط.

بعد التأكد من وجود الدالة، اطلب من PostgREST تحديث مخبأ المخطط:

```sql
NOTIFY pgrst, 'reload schema';
```

ثم أعد استعلام التحقق أعلاه. إذا كانت الدالة موجودة قبل ذلك، ابدأ بإعادة تحميل المخطط فقط ولا تعاود تطبيق الترحيلات بلا داعٍ.

## بعد الإصلاح

- لا تحذف أو تعدّل صفوف `sync_outbox` ذات الحالة `pending`.
- أعد تشغيل برنامج Windows بعد تأكيد وجود الدالة وتحديث مخبأ المخطط.
- راقب سجل `[sync-relay]` وتحقق أن الحدث ينتقل من `pending` إلى `sent`.
- لا تعتبر انتقاله إلى `sent` دليلاً على وصوله إلى هاتف آخر؛ يجب اختبار الاستقبال والتطبيق بشكل مستقل.

لا تضع مفاتيح Supabase أو محتويات `.env` في GitHub أو المحادثات أو السجلات.
