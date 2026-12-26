# تدقيق وتصميم AI Engine Control Center — PayZina AI Office

تاريخ التدقيق: 2026-12-26
الفرع: feat/ai-engine-control-center
قاعدة التنفيذ: إضافة تدريجية إلى المكتب الحالي؛ لا حذف للوكلاء الأربعة أو إعادة بناء المكتب.

## الحالة الحالية التي تم التحقق منها

- المستودع: hamadz1992/PayZina.Desktop، الفرع الافتراضي main.
- آخر إصدار PayZina-Admin على Railway: deployment ebd62299-6b47-46bb-9bc8-e36d60eb7c4d، الحالة SUCCESS، نسخة واحدة تعمل، ولا توجد pending changes أو إشعارات تحذير/حرجة.
- Supabase PayZina-Relay: ACTIVE_HEALTHY، Postgres 17.12.
- الجداول ذات الصلة الموجودة بالفعل: sync_monitor_tasks وmanager_office_reports وcloud_stores وcloud_store_snapshots وcloud_store_sync_state وcloud_devices وsync_events.
- الوكلاء الأربعة محفوظون في الواجهة والخادم بمعرفات bazaar_sync وstore_dev_sync وsecurity وissue_detection.
- مساعد المدير واجهة تقارير مستقلة وليس وكيلاً.
- مراقبة المتجر الحالية تقرأ إسقاطات Cloud Relay، وتعمل من المتصفح كل خمس دقائق. لا يوجد worker دائم للمكتب.
- مهام المزامنة تستخدم تحليل قواعد محلياً؛ لا توجد طبقة adapters لمزودي LLM.
- الأمن واكتشاف المشاكل معلنان كغير موصولين بمصادر telemetry للأجهزة والخادم.
- قرارات مساعد المدير تحفظ الموافقة/الرفض فقط ولا تنفذ إصلاحاً.

## قواعد الأمان والتكلفة

1. ZERO PAID API: الوضع الافتراضي لكل مزود هو disabled حتى التحقق من أهلية مجانية صريحة.
2. لا billing setup أو auto-recharge أو شراء credits أو ترقية خطة أو تجاوز حصص.
3. لا يعاد استخدام cookies أو جلسات تطبيقات الويب أو رموز OAuth غير المخصصة رسمياً لتكاملات المطورين.
4. تخزين أسرار المزودين في الخادم فقط، مشفرة بمفتاح منفصل من Railway؛ لا تُرسل إلى المتصفح أو سجلات التطبيق.
5. عند عدم إمكانية إثبات مجانية الطلب، يفشل المحرك مغلقاً ويضع المهمة في queued_free_quota.
6. فصل quota_exhausted عن network_error وauth_error وpermission_error وprovider_error وunknown_error. لا تتحول أخطاء المصادقة/الشبكة إلى اعتبار نفاد حصة.
7. لا إصلاحات أو تغييرات إنتاجية دون موافقة مدير محددة ومربوطة ببصمة payload.

## تقييم المزودين

- Anthropic Claude: اشتراك Claude app لا يمنح API مجانياً. لا يتم تفعيله إلا عند وجود مسار رسمي مجاني يمكن التحقق منه؛ لا نفترض ذلك.
- OpenAI ChatGPT: ChatGPT وAPI فوترتان منفصلتان. أي رصيد مجاني مشروط بأهلية حساب/اشتراك محدد؛ لا يعتمد عليه كخيار عام ولا يرسل المحرك طلباً إن لم تكن المجانية مؤكدة.
- Google Gemini: Free tier متاح لبعض المشاريع والحسابات فقط. يلزم التحقق من أهلية المشروع والحدود المجانية وعدم ربط Billing.
- Local open models: Ollama المحلي خيار مجاني؛ يحتاج اتصالاً صادراً آمناً من عميل محلي/agent gateway إلى Railway، ولا يكفي عنوان localhost في Railway.

## التصميم المقترح

### Provider registry
تعريف موحد لكل adapter: providerId، authMode، supportedModels، healthCheck، classifyError، invoke، usage/quota capability، freeEligibility. كل adapter يعلن صراحة ما لا يستطيع إثباته؛ عدم اليقين يعني عدم إرسال generation request.

### Agent runtime
إعداد منفصل لكل agentId: primaryProvider، fallbackProvider، model، autoSwitch، enabled. تحفظ هوية الوكيل وrole/system instructions وscope وmemory/thread/task references خارج إعداد المزود. تبديل المزود لا يعدل بيانات الوكيل.

### Task persistence
إضافة سجل محاولات append-only وحالة استئناف للمهمة مع provider/model، checkpoint، context reference، usage metadata، classified error، next_attempt_at، attempts. إعادة تشغيل الخادم تعيد توزيع المهام المؤهلة دون مضاعفة التنفيذ (claim lease + idempotency).

### Smart switching
الانتقال إلى البديل مسموح فقط في quota_exhausted أو provider_unavailable المؤكد، وبشرط freeEligibility=true للبديل. auth_error وinvalid_key وpermission_error توقف المحاولة وتطلب تصحيح المصادقة. network_error يعاد وفق backoff. لا fallback إذا لم يكن مزود مجاني مصرحاً.

### Approval boundary
تظل موافقة المدير على الإصلاح منفصلة عن تشغيل المهمة الذكية. كل تغيير ملف/خادم/بيانات يحتاج موافقة محددة قبل التنفيذ، ولا تنفذ موافقة عامة أو موافقة على تقرير مجردة أي إصلاح.

## مراحل التنفيذ الآمنة

1. إنهاء جرد المسارات والاختبارات الحالية وتثبيت العقود.
2. إضافة Provider Engine واختبارات تصنيف الأخطاء وسياسة صفر مدفوع دون توصيل مزود افتراضياً.
3. إضافة API وإعدادات واجهة لكل وكيل مع تخزين آمن للخادم.
4. إضافة سجل المحاولات والاستئناف والتبديل، مع اختبارات انقطاع الشبكة وحد الحصة.
5. توسيع مكتب مساعد المدير للتعارضات والمراجعة الإضافية وسجل القرارات.
6. ربط Telemetry حقيقية بعد إضافة عميل/agent محلي للأجهزة؛ لا ادعاء بمراقبة مصادر غير متصلة.
7. اختبار CI ومراجعة PR. لا دمج أو نشر أو migration إنتاجية قبل موافقة منفصلة وبعد أخذ نسخة احتياطية قابلة للاستعادة.

## بوابة قاعدة البيانات والإنتاج

لم يتم تعديل Supabase أو Railway أو ملفات main خلال مرحلة التدقيق. أداة Supabase المتاحة لا تعرض إجراءً مباشراً لتصدير نسخة احتياطية من بيانات المشروع؛ إنشاء Supabase development branch قد يترتب عليه رسم compute، لذلك لا يُنشأ دون فحص التكلفة وموافقة المستخدم. لا توجد حاجة لتعديل schema قبل اعتماد تصميم الجداول ومصدر backup موثوق.
