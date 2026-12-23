# مطابقة سجل Supabase مع migrations في Git

> تاريخ التدقيق: 2026-12-23  
> المشروع: `PayZina-Relay` — `sfkexloenuyjkofkrktl` — PostgreSQL 17.12  
> الفرع المرجعي: `main` بعد دمج PR #94 و#95  
> النطاق: قراءة سجل migrations وكتالوج PostgreSQL ومصادر Git التاريخية فقط. لا يتضمن قراءة سجلات العملاء أو المبيعات أو الديون أو المخزون.

## 1. النتيجة العددية

- سجل `supabase_migrations.schema_migrations` الحي: **38 إصداراً**.
- ملفات `supabase/migrations` في `main`: **19 ملفاً**.
- بادئات إصدار موجودة في الطرفين: **9**؛ واحد منها يحمل اسماً مختلفاً.
- إصدارات حية لا يوجد لها ملف في `main` بالبادئة نفسها: **29**.
- ملفات في `main` لا يوجد إصدارها في السجل الحي: **10**.

هذا فرق تاريخي حقيقي. لا يعني وحده أن كل ملف Git غير مطبق، ولا أن كل إصدار حي بلا ملف يحتاج إلى تطبيق. يجب التمييز بين **تاريخ migration** وبين **وجود أثر DDL حالياً**.

## 2. الإصدارات الحية بلا ملف مطابق في main

```text
202612080001  sync_events
202612080002  relay_sequence_rpc
202612080003  mobile_bootstrap_barrier
20261209000100 mobile_sync_relay
20261210142459 cloud_auth_rate_limit_rpcs
20261210142819 cloud_auth_rate_limit_rpcs
20261210143030 cloud_session_store_device_binding
20261212160224 cloud_mobile_push_tokens
20261212201045 multi_store_relay
20261212201725 security_hardening
20261212221946 grant_cloud_store_installation_binding_update
20261212222225 grant_cloud_store_sync_state_service_access
20261213073527 cloud_devices_service_role_grants
20261213101047 tighten_cloud_store_privileges
20261213101106 index_cloud_sync_foreign_keys
20261213200549 operational_schema_core_v1
20261213200557 operational_schema_integrity_v1
20261213200603 operational_schema_sync_reporting_v1
20261213200610 operational_schema_catalog_cloud_v1
20261213200626 operational_schema_security_cleanup
20261216074040 mobile_pairing_codes
20261216081647 atomic_mobile_snapshot_commit
20261219223052 allow_duplicate_cloud_store_display_names
20261221221610 owner_control_tables
20261222070330 owner_verification_consumed_at
20261222073151 owner_web_login
20261222074607 platform_control
20261222145220 admin_activation
20261222150008 remove_owner_platform_admin_tables
```

## 3. ملفات Git التي لا يظهر إصدارها في سجل الإنتاج

```text
20261210142015_cloud_auth_rate_limit_rpcs.sql
20261210142016_cloud_session_store_device_binding.sql
202612120001_multi_store_relay.sql
202612120002_security_hardening.sql
20261212180000_cloud_mobile_push_tokens.sql
202612130001_cloud_devices_service_role_grants.sql
202612140001_atomic_mobile_snapshot_commit.sql
202612150001_mobile_pairing_codes.sql
20261219200000_allow_duplicate_cloud_store_display_names.sql
20261220220000_unique_active_cloud_store_key.sql
```

## 4. مصدر تاريخي عُثر عليه

هذه مصادر Git تاريخية حقيقية، وليست تخميناً:

- الفرع `feature/supabase-relay-api` يحتوي الملفات ذات الإصدارات الحية نفسها: `202612080001` إلى `20261209000100`.
- الفرع `feature/supabase-operational-mirror` يحتوي أيضاً `20261209000200_app_mirror_foundation.sql` و`20261209000300_mobile_device_refresh.sql`؛ هذان الإصداران **غير موجودين** في سجل الإنتاج الحالي، ولذلك لا ينبغي إضافتهما إلى سلسلة applied.
- الفروع `feature/central-supabase-database` و`feature/supabase-cloud-username-auth` و`docs/owner-control-panel` و`fix/owner-approved-windows-rekey` تحفظ أجزاء من ملفات relay/auth/install التاريخية.
- ملفات owner-control الأصلية موجودة في تاريخ commits الخاص بـPR #84 و#85 و#86، ومنها:
  - `20261221231500_owner_control_tables.sql`
  - `20261222080500_owner_verification_consumed_at.sql`
  - `20261222083000_owner_web_login.sql`
  - `20261222085000_platform_control.sql`
- هذه الملفات التاريخية لا تستخدم بادئات الإصدارات الموجودة في سجل الإنتاج الحالي. كما أن PR #87 أعاد التراجع عن owner/platform control في Git. لا يجوز إعادة تسمية الملفات أو اعتبارها مطابقة للإصدارات الحية دون مقارنة DDL كاملة.
- لم أعثر بعد على مصدر SQL موثوق في `main` أو الفروع التي فُحصت لمجموعة `operational_schema_* v1` أو لإصداري `admin_activation` و`remove_owner_platform_admin_tables`.

## 5. مطابقة أولية للأثر البنيوي — ليست تصريحاً بإعادة التشغيل

| ملف Git غير المسجل | إصدار حي مرشح | دليل الكتالوج الحي | الحالة |
|---|---|---|---|
| `20261210142015_cloud_auth_rate_limit_rpcs` | `20261210142459` و/أو `20261210142819` | الدالتان `cloud_record_login_failure` و`cloud_clear_login_failures` موجودتان | يحتاج مقارنة تعريف الدالتين بكل نسخة SQL؛ لا نعرف بعد لماذا يوجد إصداران بالاسم الحي نفسه |
| `20261210142016_cloud_session_store_device_binding` | `20261210143030` | `store_id` و`device_id` غير قابلين لـNULL والفهرس `cloud_sessions_store_device_idx` موجود | أثر مطابق ظاهرياً؛ يلزم تدقيق القيود والصلاحيات |
| `202612120001_multi_store_relay` | `20261212201045` | جداول المتاجر والأجهزة وحالة المزامنة، ودالة تطبيع المفتاح والفهارس موجودة | يحتاج مقارنة DDL/قيود/FK كاملة |
| `202612120002_security_hardening` | `20261212201725` | دالة `normalize_cloud_store_key` موجودة | يلزم مقارنة `proconfig` وEXECUTE grants |
| `20261212180000_cloud_mobile_push_tokens` | `20261212160224` | الجدول والفهارس موجودة | يحتاج مقارنة الأعمدة والقيود والمنح |
| `202612130001_cloud_devices_service_role_grants` | `20261213073527` | جدول `cloud_devices` موجود | يلزم تدقيق grants الدقيقة |
| `202612140001_atomic_mobile_snapshot_commit` | `20261216081647` | دوال bootstrap/commit/ack موجودة | يحتاج مقارنة تعريف كل دالة وأعمدتها وصلاحياتها |
| `202612150001_mobile_pairing_codes` | `20261216074040` | جدول `cloud_pairing_codes` وفهارسه موجودة | الجدول موجود، لكن لا توجد RPC ذرّية لاستهلاك الرمز وإنشاء الجلسة |
| `20261219200000_allow_duplicate_cloud_store_display_names` | `20261219223052` | الفهرس العام القديم غير موجود، ودالة enrollment الحالية موجودة | يحتاج مقارنة تعريف الدالة والقيود |
| `20261220220000_unique_active_cloud_store_key` | لا يوجد إصدار حي بالبادئة نفسها | الفهرس `cloud_stores_active_store_key_unique` موجود فعلياً في الكتالوج | أثر يتيم بالنسبة إلى سجل migrations؛ لا تعِد إنشاءه ولا تحذفه |

هناك أيضاً إصدار مشترك بالبادئة `20261210142014`: اسم السجل الحي `cloud_username_auth_and_store_snapshot`، بينما اسم ملف Git هو `cloud_username_auth`. لا يكفي تطابق البادئة لإثبات تطابق محتوى الملف.

## 6. ما يثبته الكتالوج بخصوص متطلبات المرحلة 2

### استهلاك رمز الربط

في `supabase/functions/payzina-sync-relay/index.ts`، يقوم `redeemPairing` بتحديث `cloud_pairing_codes.used_at` أولاً، ثم يجلب المحل والحساب والجهاز، ثم ينشئ جلسة `cloud_sessions` في طلب منفصل. إذا فشل التحقق أو إنشاء الجهاز أو الجلسة بعد تحديث `used_at`، يبقى الرمز مستهلكاً. لا توجد دالة Postgres عامة باسم pairing/redeem تنفذ هذه الخطوات في معاملة واحدة.

### مفتاح تثبيت الهاتف

- جدول `cloud_devices` الحالي لا يحتوي مفتاحاً عاماً أو بصمة مفتاح توقيع.
- جدول `cloud_sessions` لا يربط الجلسة بمفتاح توقيع.
- لم يظهر جدول لمفاتيح تثبيت الهاتف في مخطط `public`.
- `cloud_installation_credentials` الموجود حالياً هو اعتماد تثبيت Windows المشفر؛ لا يمثل مفتاح توقيع Android.

إذن مفاتيح توقيع الهاتف واستبدال التثبيت القديم لم تُنفذ في المخطط الحي الحالي.

## 7. خطة المطابقة الآمنة المقترحة

1. **استرجاع المصدر التاريخي**: نسخ ملفات SQL الأصلية من commits/branches المعروفة إلى مساحة تدقيق محلية، مع حفظ SHA لكل ملف ومصدره. لا نغيّر أسماء الإصدارات ولا نضع ملفات archival في `supabase/migrations` بعد.
2. **بناء manifest للمطابقة**: لكل إصدار حي، نسجل مصدر SQL، وملف Git المقابل إن وجد، ونتيجة مقارنة الجداول والأعمدة والقيود والفهارس والدوال وRLS/grants، ونصنفه `verified` أو `partial` أو `unresolved`.
3. **فصل الأثر اليتيم عن التاريخ**: مثل `cloud_stores_active_store_key_unique`؛ وجوده في الكتالوج لا يثبت أن migration محددة سُجلت applied. لا نعيد تشغيل SQL ولا نغيّر الفهرس.
4. **الإصدارات التي لا يوجد لها مصدر أصلي**: لا نعيد كتابة SQL تخمينياً. نبحث في نسخ احتياطية/CI artifacts/commits إضافية. إذا لم يوجد المصدر، نعرض عليك خياراً موثقاً لإنشاء baseline/archival strategy منفصلة.
5. **أي إصلاح لسجل الإنتاج**: أي `migration repair` أو إدخال/تعديل صفوف في `supabase_migrations.schema_migrations` أو `db pull` يطلب تسجيل baseline هو كتابة في قاعدة الإنتاج. لن ننفذه قبل عرض SQL/الأوامر، الأثر المتوقع، خطة التراجع، والتحقق عليك والحصول على موافقتك.
6. **بعد اعتماد المطابقة فقط**: PR مستقل صغير لذرّية pairing code، ثم PR مستقل لمفتاح توقيع Android واستبدال التثبيت القديم. أي migration جديدة ستكون additive، واختبارها محلياً أولاً، ولن تُطبق على الإنتاج دون موافقة منفصلة.

## 8. ما لم يحدث

- لم تُنفذ أي DDL أو DML أو `migration repair` أو `db pull` على Supabase الإنتاجية.
- لم تُقرأ صفوف العملاء أو الفواتير أو الديون أو المخزون؛ الاستعلامات كانت على migration history وكتالوج PostgreSQL فقط.
- لم تُنشر Edge Functions.
- لم تُدمج PR #89 أو #93، ولم تُعدّل.
- لم تُنشر صفحة `pages.dev`.
