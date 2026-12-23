# تدقيق مخطط Supabase الحي — PayZina

> تاريخ الالتقاط: 2026-12-23  
> المشروع: `PayZina-Relay` (`sfkexloenuyjkofkrktl`) — PostgreSQL 17.12 — المنطقة `eu-west-1`  
> النطاق: مخطط التطبيق `public` فقط. التقرير لا يحتوي قيم سجلات العملاء أو الفواتير.

## ملخص تنفيذي

- جداول `public`: **55**؛ جميعها عليها RLS مفعّل.
- سياسات RLS في `public`: **0** حسب `pg_policies` وقت الالتقاط.
- `anon` و`authenticated`: لا يملكان SELECT/INSERT/UPDATE/DELETE على أي من جداول `public`.
- `service_role`: يملك SELECT/INSERT/UPDATE على 21 جدولاً وDELETE على 18 من أصل 55.
- سجل Supabase الحي: **38 migrations**.
- ملفات `supabase/migrations` في Git على `main`: **19**.
- تطابق بادئة الإصدار حرفياً: **9** فقط.

## فرق migrations الحي عن المستودع

### إصدارات موجودة في سجل Supabase ولا يوجد لها ملف Git بنفس بادئة الإصدار

- `202612080001` — `sync_events`
- `202612080002` — `relay_sequence_rpc`
- `202612080003` — `mobile_bootstrap_barrier`
- `20261209000100` — `mobile_sync_relay`
- `20261210142459` — `cloud_auth_rate_limit_rpcs`
- `20261210142819` — `cloud_auth_rate_limit_rpcs`
- `20261210143030` — `cloud_session_store_device_binding`
- `20261212160224` — `cloud_mobile_push_tokens`
- `20261212201045` — `multi_store_relay`
- `20261212201725` — `security_hardening`
- `20261212221946` — `grant_cloud_store_installation_binding_update`
- `20261212222225` — `grant_cloud_store_sync_state_service_access`
- `20261213073527` — `cloud_devices_service_role_grants`
- `20261213101047` — `tighten_cloud_store_privileges`
- `20261213101106` — `index_cloud_sync_foreign_keys`
- `20261213200549` — `operational_schema_core_v1`
- `20261213200557` — `operational_schema_integrity_v1`
- `20261213200603` — `operational_schema_sync_reporting_v1`
- `20261213200610` — `operational_schema_catalog_cloud_v1`
- `20261213200626` — `operational_schema_security_cleanup`
- `20261216074040` — `mobile_pairing_codes`
- `20261216081647` — `atomic_mobile_snapshot_commit`
- `20261219223052` — `allow_duplicate_cloud_store_display_names`
- `20261221221610` — `owner_control_tables`
- `20261222070330` — `owner_verification_consumed_at`
- `20261222073151` — `owner_web_login`
- `20261222074607` — `platform_control`
- `20261222145220` — `admin_activation`
- `20261222150008` — `remove_owner_platform_admin_tables`

### ملفات Git التي لا يظهر إصدارها في سجل Supabase الحي

- `20261210142015_cloud_auth_rate_limit_rpcs.sql`
- `20261210142016_cloud_session_store_device_binding.sql`
- `202612120001_multi_store_relay.sql`
- `202612120002_security_hardening.sql`
- `20261212180000_cloud_mobile_push_tokens.sql`
- `202612130001_cloud_devices_service_role_grants.sql`
- `202612140001_atomic_mobile_snapshot_commit.sql`
- `202612150001_mobile_pairing_codes.sql`
- `20261219200000_allow_duplicate_cloud_store_display_names.sql`
- `20261220220000_unique_active_cloud_store_key.sql`

### سجل Supabase الحي كاملاً

- `202612080001` — `sync_events`
- `202612080002` — `relay_sequence_rpc`
- `202612080003` — `mobile_bootstrap_barrier`
- `20261209000100` — `mobile_sync_relay`
- `20261210142014` — `cloud_username_auth_and_store_snapshot`
- `20261210142459` — `cloud_auth_rate_limit_rpcs`
- `20261210142819` — `cloud_auth_rate_limit_rpcs`
- `20261210143030` — `cloud_session_store_device_binding`
- `20261212160224` — `cloud_mobile_push_tokens`
- `20261212201045` — `multi_store_relay`
- `20261212201725` — `security_hardening`
- `20261212221946` — `grant_cloud_store_installation_binding_update`
- `20261212222225` — `grant_cloud_store_sync_state_service_access`
- `20261213073527` — `cloud_devices_service_role_grants`
- `20261213101047` — `tighten_cloud_store_privileges`
- `20261213101106` — `index_cloud_sync_foreign_keys`
- `20261213200549` — `operational_schema_core_v1`
- `20261213200557` — `operational_schema_integrity_v1`
- `20261213200603` — `operational_schema_sync_reporting_v1`
- `20261213200610` — `operational_schema_catalog_cloud_v1`
- `20261213200626` — `operational_schema_security_cleanup`
- `20261216074040` — `mobile_pairing_codes`
- `20261216081647` — `atomic_mobile_snapshot_commit`
- `20261217140728` — `cloud_request_nonces`
- `20261217141759` — `fix_mobile_snapshot_commit_ambiguous_column`
- `20261218080128` — `chunked_mobile_snapshot_upload`
- `20261218080344` — `fix_snapshot_chunk_row_totals`
- `20261218212206` — `per_installation_cloud_credentials`
- `20261218221324` — `bind_existing_cloud_installation`
- `20261219152222` — `owner_approved_cloud_installation_rekey`
- `20261219171249` — `per_user_mobile_permissions`
- `20261219223052` — `allow_duplicate_cloud_store_display_names`
- `20261221221610` — `owner_control_tables`
- `20261222070330` — `owner_verification_consumed_at`
- `20261222073151` — `owner_web_login`
- `20261222074607` — `platform_control`
- `20261222145220` — `admin_activation`
- `20261222150008` — `remove_owner_platform_admin_tables`

### ملفات Git كاملة

- `20261210142014_cloud_username_auth.sql`
- `20261210142015_cloud_auth_rate_limit_rpcs.sql`
- `20261210142016_cloud_session_store_device_binding.sql`
- `202612120001_multi_store_relay.sql`
- `202612120002_security_hardening.sql`
- `20261212180000_cloud_mobile_push_tokens.sql`
- `202612130001_cloud_devices_service_role_grants.sql`
- `202612140001_atomic_mobile_snapshot_commit.sql`
- `202612150001_mobile_pairing_codes.sql`
- `20261217140728_cloud_request_nonces.sql`
- `20261217141759_fix_mobile_snapshot_commit_ambiguous_column.sql`
- `20261218080128_chunked_mobile_snapshot_upload.sql`
- `20261218080344_fix_snapshot_chunk_row_totals.sql`
- `20261218212206_per_installation_cloud_credentials.sql`
- `20261218221324_bind_existing_cloud_installation.sql`
- `20261219152222_owner_approved_cloud_installation_rekey.sql`
- `20261219171249_per_user_mobile_permissions.sql`
- `20261219200000_allow_duplicate_cloud_store_display_names.sql`
- `20261220220000_unique_active_cloud_store_key.sql`

**النتيجة:** هناك drift تاريخي مهم. من الأمثلة: migrations تأسيس Relay `202612080001` إلى `20261209000100`، ومجموعة المخطط التشغيلي `20261213200549` إلى `20261213200626`، ومجموعة تحكم وإدارة `20261221221610` إلى `20261222150008` غير موجودة كملفات في مجلد migrations الحالي. كما أن بعض الملفات الموجودة تحمل إصدارات مختلفة عن السجل الحي. لا يجوز إنشاء ملفات بديلة بالتخمين أو إعادة تشغيل migrations على الإنتاج.

## RLS والصلاحيات

- كل الجداول الـ55 في `public` عليها RLS.
- لا توجد سياسات RLS في `public` في وقت الالتقاط.
- الدوران `anon` و`authenticated` لا يملكان CRUD مباشراً على الجداول.
- Edge Functions تستخدم `service_role`، وهو يتجاوز RLS، ولذلك يصبح تحقق الهوية والصلاحيات داخل Edge Function والدوال المميزة مهماً جداً.
- يوجد 16 دالة `SECURITY DEFINER` في `public`. يلزم مراجعة جسم كل دالة قبل أي تغيير؛ هذا الجرد لا يثبت سلامة منطقها.

### دوال SECURITY DEFINER

- `abort_mobile_bootstrap(p_store_id uuid, p_bootstrap_token text)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `ack_cloud_store_sync_sequence(p_store_id uuid, p_sequence bigint)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `append_sync_event(p_store_id uuid, p_device_id character varying, p_operation_id character varying, p_entity_type character varying, p_entity_id character varying, p_event_type character varying, p_schema_version integer, p_aggregate_version bigint, p_payload jsonb, p_actor_user_id uuid, p_created_at timestamp with time zone, p_bootstrap_token text)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `approve_cloud_installation_rekey(p_code_hash text, p_store_id uuid, p_owner_source_user_id uuid, p_device_id text, p_approver_ip_hash text)` — owner: `postgres`; config: `search_path=public`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `begin_mobile_bootstrap(p_store_id uuid)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `begin_mobile_bootstrap_v2(p_store_id uuid)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `bind_existing_cloud_installation(p_store_id uuid, p_store_key text, p_installation_id uuid, p_owner_source_user_id uuid, p_secret_ciphertext text, p_ip_hash text)` — owner: `postgres`; config: `search_path=""`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `cloud_clear_login_failures(p_key text)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `cloud_record_login_failure(p_key text)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `commit_mobile_bootstrap_snapshot(p_store_id uuid, p_bootstrap_token text, p_expected_snapshot_version bigint, p_snapshot jsonb)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `commit_mobile_bootstrap_snapshot_chunks(p_store_id uuid, p_bootstrap_token text, p_expected_snapshot_version bigint, p_manifest jsonb, p_total_chunks integer, p_total_rows bigint)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `complete_mobile_bootstrap(p_store_id uuid, p_bootstrap_token text)` — owner: `postgres`; config: `search_path=public, pg_temp`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `consume_cloud_request_nonce(p_nonce_hash text, p_expires_at timestamp with time zone)` — owner: `postgres`; config: `search_path=public`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `create_cloud_installation_rekey_request(p_store_id uuid, p_installation_id uuid, p_owner_source_user_id uuid, p_secret_ciphertext text, p_code_hash text, p_requester_ip_hash text, p_expires_at timestamp with time zone)` — owner: `postgres`; config: `search_path=public`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `enroll_cloud_installation(p_store_id uuid, p_store_key text, p_display_name text, p_installation_id uuid, p_owner_source_user_id uuid, p_secret_ciphertext text, p_ip_hash text)` — owner: `postgres`; config: `search_path=public`; grants: `postgres:EXECUTE, service_role:EXECUTE`
- `rls_auto_enable()` — owner: `postgres`; config: `search_path=pg_catalog`; grants: `postgres:EXECUTE`

### Triggers

- `trg_guard_cloud_store_identity_update` على `cloud_store_identity` — BEFORE UPDATE: `EXECUTE FUNCTION guard_cloud_store_identity_update()`
- `trg_expenses_touch_updated_at` على `expenses` — BEFORE UPDATE: `EXECUTE FUNCTION touch_updated_at()`
- `product_barcodes_primary_conflict` على `product_barcodes` — BEFORE INSERT: `EXECUTE FUNCTION enforce_alias_barcode_uniqueness()`
- `product_barcodes_primary_conflict` على `product_barcodes` — BEFORE UPDATE: `EXECUTE FUNCTION enforce_alias_barcode_uniqueness()`
- `products_barcode_alias_conflict` على `products` — BEFORE INSERT: `EXECUTE FUNCTION enforce_product_barcode_uniqueness()`
- `products_barcode_alias_conflict` على `products` — BEFORE UPDATE: `EXECUTE FUNCTION enforce_product_barcode_uniqueness()`
- `trg_sales_touch_updated_at` على `sales` — BEFORE UPDATE: `EXECUTE FUNCTION touch_updated_at()`

### الفهارس

عدد فهارس `public` في كتالوج PostgreSQL: **154**.

- `audit_logs.audit_logs_pkey`: `CREATE UNIQUE INDEX audit_logs_pkey ON public.audit_logs USING btree (id)`
- `audit_logs.idx_audit_logs_created`: `CREATE INDEX idx_audit_logs_created ON public.audit_logs USING btree (created_at DESC)`
- `audit_logs.idx_audit_logs_request_id`: `CREATE INDEX idx_audit_logs_request_id ON public.audit_logs USING btree (request_id) WHERE (request_id IS NOT NULL)`
- `auth_login_attempts.auth_login_attempts_pkey`: `CREATE UNIQUE INDEX auth_login_attempts_pkey ON public.auth_login_attempts USING btree (username, client_ip)`
- `auth_login_attempts.idx_auth_login_attempts_blocked_until`: `CREATE INDEX idx_auth_login_attempts_blocked_until ON public.auth_login_attempts USING btree (blocked_until)`
- `auth_login_attempts.idx_auth_login_attempts_user_window`: `CREATE INDEX idx_auth_login_attempts_user_window ON public.auth_login_attempts USING btree (username, first_failed_at DESC)`
- `auth_sessions.auth_sessions_pkey`: `CREATE UNIQUE INDEX auth_sessions_pkey ON public.auth_sessions USING btree (id)`
- `auth_sessions.auth_sessions_token_hash_key`: `CREATE UNIQUE INDEX auth_sessions_token_hash_key ON public.auth_sessions USING btree (token_hash)`
- `auth_sessions.idx_auth_sessions_expiry`: `CREATE INDEX idx_auth_sessions_expiry ON public.auth_sessions USING btree (expires_at)`
- `auth_sessions.idx_auth_sessions_user_expires`: `CREATE INDEX idx_auth_sessions_user_expires ON public.auth_sessions USING btree (user_id, expires_at)`
- `cash_movements.cash_movements_pkey`: `CREATE UNIQUE INDEX cash_movements_pkey ON public.cash_movements USING btree (id)`
- `cash_movements.idx_cash_movements_created`: `CREATE INDEX idx_cash_movements_created ON public.cash_movements USING btree (created_at DESC)`
- `cash_movements.idx_cash_movements_reference_type_id`: `CREATE INDEX idx_cash_movements_reference_type_id ON public.cash_movements USING btree (reference_type, reference_id)`
- `cash_movements.idx_cash_movements_session_created`: `CREATE INDEX idx_cash_movements_session_created ON public.cash_movements USING btree (session_id, created_at DESC)`
- `cash_sessions.cash_sessions_pkey`: `CREATE UNIQUE INDEX cash_sessions_pkey ON public.cash_sessions USING btree (id)`
- `cash_sessions.uq_one_open_cash_session`: `CREATE UNIQUE INDEX uq_one_open_cash_session ON public.cash_sessions USING btree (status) WHERE ((status)::text = 'open'::text)`
- `categories.categories_name_key`: `CREATE UNIQUE INDEX categories_name_key ON public.categories USING btree (name)`
- `categories.categories_pkey`: `CREATE UNIQUE INDEX categories_pkey ON public.categories USING btree (id)`
- `cloud_accounts.cloud_accounts_pkey`: `CREATE UNIQUE INDEX cloud_accounts_pkey ON public.cloud_accounts USING btree (source_user_id)`
- `cloud_accounts.cloud_accounts_store_source_user_unique`: `CREATE UNIQUE INDEX cloud_accounts_store_source_user_unique ON public.cloud_accounts USING btree (store_id, source_user_id)`
- `cloud_accounts.cloud_accounts_store_username_unique`: `CREATE UNIQUE INDEX cloud_accounts_store_username_unique ON public.cloud_accounts USING btree (store_id, lower((username)::text))`
- `cloud_accounts.cloud_accounts_username_lower_idx`: `CREATE INDEX cloud_accounts_username_lower_idx ON public.cloud_accounts USING btree (lower((username)::text))`
- `cloud_devices.cloud_devices_pkey`: `CREATE UNIQUE INDEX cloud_devices_pkey ON public.cloud_devices USING btree (store_id, device_id)`
- `cloud_devices.cloud_devices_store_source_user_idx`: `CREATE INDEX cloud_devices_store_source_user_idx ON public.cloud_devices USING btree (store_id, source_user_id)`
- `cloud_devices.cloud_devices_store_status_idx`: `CREATE INDEX cloud_devices_store_status_idx ON public.cloud_devices USING btree (store_id, status, requested_at DESC)`
- `cloud_install_enrollment_attempts.cloud_install_enrollment_attempts_pkey`: `CREATE UNIQUE INDEX cloud_install_enrollment_attempts_pkey ON public.cloud_install_enrollment_attempts USING btree (ip_hash)`
- `cloud_installation_credentials.cloud_installation_credentials_pkey`: `CREATE UNIQUE INDEX cloud_installation_credentials_pkey ON public.cloud_installation_credentials USING btree (installation_id)`
- `cloud_installation_credentials.cloud_installation_credentials_store_id_key`: `CREATE UNIQUE INDEX cloud_installation_credentials_store_id_key ON public.cloud_installation_credentials USING btree (store_id)`
- `cloud_installation_credentials.cloud_installation_credentials_store_idx`: `CREATE INDEX cloud_installation_credentials_store_idx ON public.cloud_installation_credentials USING btree (store_id)`
- `cloud_installation_rekey_approval_attempts.cloud_installation_rekey_approval_attempts_pkey`: `CREATE UNIQUE INDEX cloud_installation_rekey_approval_attempts_pkey ON public.cloud_installation_rekey_approval_attempts USING btree (ip_hash)`
- `cloud_installation_rekey_approval_attempts.cloud_installation_rekey_approval_attempts_updated_idx`: `CREATE INDEX cloud_installation_rekey_approval_attempts_updated_idx ON public.cloud_installation_rekey_approval_attempts USING btree (updated_at)`
- `cloud_installation_rekey_requests.cloud_installation_rekey_ip_created_idx`: `CREATE INDEX cloud_installation_rekey_ip_created_idx ON public.cloud_installation_rekey_requests USING btree (requester_ip_hash, created_at DESC)`
- `cloud_installation_rekey_requests.cloud_installation_rekey_one_pending_per_installation_idx`: `CREATE UNIQUE INDEX cloud_installation_rekey_one_pending_per_installation_idx ON public.cloud_installation_rekey_requests USING btree (installation_id) WHERE (used_at IS NULL)`
- `cloud_installation_rekey_requests.cloud_installation_rekey_requests_code_hash_key`: `CREATE UNIQUE INDEX cloud_installation_rekey_requests_code_hash_key ON public.cloud_installation_rekey_requests USING btree (code_hash)`
- `cloud_installation_rekey_requests.cloud_installation_rekey_requests_pkey`: `CREATE UNIQUE INDEX cloud_installation_rekey_requests_pkey ON public.cloud_installation_rekey_requests USING btree (id)`
- `cloud_login_attempts.cloud_login_attempts_pkey`: `CREATE UNIQUE INDEX cloud_login_attempts_pkey ON public.cloud_login_attempts USING btree (username_key)`
- `cloud_mobile_push_tokens.cloud_mobile_push_tokens_pkey`: `CREATE UNIQUE INDEX cloud_mobile_push_tokens_pkey ON public.cloud_mobile_push_tokens USING btree (id)`
- `cloud_mobile_push_tokens.cloud_mobile_push_tokens_source_user_idx`: `CREATE INDEX cloud_mobile_push_tokens_source_user_idx ON public.cloud_mobile_push_tokens USING btree (source_user_id)`
- `cloud_mobile_push_tokens.cloud_mobile_push_tokens_store_device_key`: `CREATE UNIQUE INDEX cloud_mobile_push_tokens_store_device_key ON public.cloud_mobile_push_tokens USING btree (store_id, device_id)`
- `cloud_mobile_push_tokens.cloud_mobile_push_tokens_store_source_user_idx`: `CREATE INDEX cloud_mobile_push_tokens_store_source_user_idx ON public.cloud_mobile_push_tokens USING btree (store_id, source_user_id)`
- `cloud_mobile_push_tokens.idx_cloud_mobile_push_tokens_active`: `CREATE INDEX idx_cloud_mobile_push_tokens_active ON public.cloud_mobile_push_tokens USING btree (store_id, active)`
- `cloud_pairing_codes.cloud_pairing_codes_live_hash_idx`: `CREATE UNIQUE INDEX cloud_pairing_codes_live_hash_idx ON public.cloud_pairing_codes USING btree (code_hash) WHERE (used_at IS NULL)`
- `cloud_pairing_codes.cloud_pairing_codes_pkey`: `CREATE UNIQUE INDEX cloud_pairing_codes_pkey ON public.cloud_pairing_codes USING btree (id)`
- `cloud_pairing_codes.cloud_pairing_codes_store_idx`: `CREATE INDEX cloud_pairing_codes_store_idx ON public.cloud_pairing_codes USING btree (store_id, created_at DESC)`
- `cloud_request_nonces.cloud_request_nonces_expires_at_idx`: `CREATE INDEX cloud_request_nonces_expires_at_idx ON public.cloud_request_nonces USING btree (expires_at)`
- `cloud_request_nonces.cloud_request_nonces_pkey`: `CREATE UNIQUE INDEX cloud_request_nonces_pkey ON public.cloud_request_nonces USING btree (nonce_hash)`
- `cloud_sessions.cloud_sessions_access_token_hash_key`: `CREATE UNIQUE INDEX cloud_sessions_access_token_hash_key ON public.cloud_sessions USING btree (access_token_hash)`
- `cloud_sessions.cloud_sessions_expiry_idx`: `CREATE INDEX cloud_sessions_expiry_idx ON public.cloud_sessions USING btree (expires_at)`
- `cloud_sessions.cloud_sessions_pkey`: `CREATE UNIQUE INDEX cloud_sessions_pkey ON public.cloud_sessions USING btree (id)`
- `cloud_sessions.cloud_sessions_refresh_token_hash_key`: `CREATE UNIQUE INDEX cloud_sessions_refresh_token_hash_key ON public.cloud_sessions USING btree (refresh_token_hash)`
- `cloud_sessions.cloud_sessions_source_user_idx`: `CREATE INDEX cloud_sessions_source_user_idx ON public.cloud_sessions USING btree (source_user_id)`
- `cloud_sessions.cloud_sessions_store_device_idx`: `CREATE INDEX cloud_sessions_store_device_idx ON public.cloud_sessions USING btree (store_id, device_id)`
- `cloud_sessions.cloud_sessions_store_source_user_idx`: `CREATE INDEX cloud_sessions_store_source_user_idx ON public.cloud_sessions USING btree (store_id, source_user_id)`
- `cloud_snapshot_upload_chunks.cloud_snapshot_upload_chunks_created_at_idx`: `CREATE INDEX cloud_snapshot_upload_chunks_created_at_idx ON public.cloud_snapshot_upload_chunks USING btree (created_at)`
- `cloud_snapshot_upload_chunks.cloud_snapshot_upload_chunks_pkey`: `CREATE UNIQUE INDEX cloud_snapshot_upload_chunks_pkey ON public.cloud_snapshot_upload_chunks USING btree (store_id, bootstrap_token, collection, chunk_index)`
- `cloud_store_config.cloud_store_config_pkey`: `CREATE UNIQUE INDEX cloud_store_config_pkey ON public.cloud_store_config USING btree (singleton)`
- `cloud_store_config.cloud_store_config_store_id_key`: `CREATE UNIQUE INDEX cloud_store_config_store_id_key ON public.cloud_store_config USING btree (store_id)`
- `cloud_store_identity.cloud_store_identity_pkey`: `CREATE UNIQUE INDEX cloud_store_identity_pkey ON public.cloud_store_identity USING btree (singleton)`
- `cloud_store_identity.uq_cloud_store_identity_store_key`: `CREATE UNIQUE INDEX uq_cloud_store_identity_store_key ON public.cloud_store_identity USING btree (lower(store_key)) WHERE (store_key IS NOT NULL)`
- `cloud_store_snapshots.cloud_store_snapshots_pkey`: `CREATE UNIQUE INDEX cloud_store_snapshots_pkey ON public.cloud_store_snapshots USING btree (store_id)`
- `cloud_store_sync_state.cloud_store_sync_state_pkey`: `CREATE UNIQUE INDEX cloud_store_sync_state_pkey ON public.cloud_store_sync_state USING btree (store_id)`
- `cloud_stores.cloud_stores_active_store_key_unique`: `CREATE UNIQUE INDEX cloud_stores_active_store_key_unique ON public.cloud_stores USING btree (lower(btrim(store_key))) WHERE (status = 'active'::text)`
- `cloud_stores.cloud_stores_installation_id_key`: `CREATE UNIQUE INDEX cloud_stores_installation_id_key ON public.cloud_stores USING btree (installation_id)`
- `cloud_stores.cloud_stores_installation_id_unique`: `CREATE UNIQUE INDEX cloud_stores_installation_id_unique ON public.cloud_stores USING btree (installation_id) WHERE (installation_id IS NOT NULL)`
- `cloud_stores.cloud_stores_pkey`: `CREATE UNIQUE INDEX cloud_stores_pkey ON public.cloud_stores USING btree (store_id)`
- `cloud_sync_state.cloud_sync_state_pkey`: `CREATE UNIQUE INDEX cloud_sync_state_pkey ON public.cloud_sync_state USING btree (singleton)`
- `cloud_user_permissions.cloud_user_permissions_pkey`: `CREATE UNIQUE INDEX cloud_user_permissions_pkey ON public.cloud_user_permissions USING btree (store_id, source_user_id)`
- `cloud_user_permissions.cloud_user_permissions_updated_at_idx`: `CREATE INDEX cloud_user_permissions_updated_at_idx ON public.cloud_user_permissions USING btree (store_id, updated_at DESC)`
- `customer_payment_allocations.customer_payment_allocations_customer_payment_id_sale_id_key`: `CREATE UNIQUE INDEX customer_payment_allocations_customer_payment_id_sale_id_key ON public.customer_payment_allocations USING btree (customer_payment_id, sale_id)`
- `customer_payment_allocations.customer_payment_allocations_pkey`: `CREATE UNIQUE INDEX customer_payment_allocations_pkey ON public.customer_payment_allocations USING btree (id)`
- `customer_payment_allocations.idx_customer_payment_alloc_payment`: `CREATE INDEX idx_customer_payment_alloc_payment ON public.customer_payment_allocations USING btree (customer_payment_id)`
- `customer_payment_allocations.idx_customer_payment_alloc_sale`: `CREATE INDEX idx_customer_payment_alloc_sale ON public.customer_payment_allocations USING btree (sale_id)`
- `customer_payments.customer_payments_pkey`: `CREATE UNIQUE INDEX customer_payments_pkey ON public.customer_payments USING btree (id)`
- `customer_payments.idx_customer_payments_created_at`: `CREATE INDEX idx_customer_payments_created_at ON public.customer_payments USING btree (created_at DESC)`
- `customer_payments.idx_customer_payments_customer`: `CREATE INDEX idx_customer_payments_customer ON public.customer_payments USING btree (customer_id, created_at DESC)`
- `customer_payments.idx_customer_payments_source_sale`: `CREATE INDEX idx_customer_payments_source_sale ON public.customer_payments USING btree (source_sale_id)`
- `customer_payments.uq_customer_payments_source_sale`: `CREATE UNIQUE INDEX uq_customer_payments_source_sale ON public.customer_payments USING btree (source_sale_id) WHERE (source_sale_id IS NOT NULL)`
- `customers.customers_pkey`: `CREATE UNIQUE INDEX customers_pkey ON public.customers USING btree (id)`
- `customers.idx_customers_name`: `CREATE INDEX idx_customers_name ON public.customers USING btree (name)`
- `customers.idx_customers_phone`: `CREATE INDEX idx_customers_phone ON public.customers USING btree (phone)`
- `customers.idx_customers_updated_at_id`: `CREATE INDEX idx_customers_updated_at_id ON public.customers USING btree (updated_at, id)`
- `customers.uq_default_customer`: `CREATE UNIQUE INDEX uq_default_customer ON public.customers USING btree (is_default) WHERE (is_default = true)`
- `expenses.expenses_pkey`: `CREATE UNIQUE INDEX expenses_pkey ON public.expenses USING btree (id)`
- `expenses.idx_expenses_active_created`: `CREATE INDEX idx_expenses_active_created ON public.expenses USING btree (created_at DESC) WHERE ((status)::text = 'active'::text)`
- `expenses.idx_expenses_created`: `CREATE INDEX idx_expenses_created ON public.expenses USING btree (created_at DESC)`
- `expenses.idx_expenses_updated_at`: `CREATE INDEX idx_expenses_updated_at ON public.expenses USING btree (updated_at DESC)`
- `favorite_products.favorite_products_pkey`: `CREATE UNIQUE INDEX favorite_products_pkey ON public.favorite_products USING btree (user_id, product_id)`
- `mobile_push_tokens.idx_mobile_push_tokens_active`: `CREATE INDEX idx_mobile_push_tokens_active ON public.mobile_push_tokens USING btree (active)`
- `mobile_push_tokens.mobile_push_tokens_pkey`: `CREATE UNIQUE INDEX mobile_push_tokens_pkey ON public.mobile_push_tokens USING btree (id)`
- `mobile_push_tokens.mobile_push_tokens_token_key`: `CREATE UNIQUE INDEX mobile_push_tokens_token_key ON public.mobile_push_tokens USING btree (token)`
- `mobile_push_tokens.uq_mobile_push_tokens_single_active`: `CREATE UNIQUE INDEX uq_mobile_push_tokens_single_active ON public.mobile_push_tokens USING btree (active) WHERE (active = true)`
- `payments.idx_payments_sale`: `CREATE INDEX idx_payments_sale ON public.payments USING btree (sale_id)`
- `payments.payments_pkey`: `CREATE UNIQUE INDEX payments_pkey ON public.payments USING btree (id)`
- `permissions.permissions_code_key`: `CREATE UNIQUE INDEX permissions_code_key ON public.permissions USING btree (code)`
- `permissions.permissions_pkey`: `CREATE UNIQUE INDEX permissions_pkey ON public.permissions USING btree (id)`
- `print_settings.print_settings_pkey`: `CREATE UNIQUE INDEX print_settings_pkey ON public.print_settings USING btree (id)`
- `product_barcodes.product_barcodes_barcode_unique`: `CREATE UNIQUE INDEX product_barcodes_barcode_unique ON public.product_barcodes USING btree (barcode)`
- `product_barcodes.product_barcodes_pkey`: `CREATE UNIQUE INDEX product_barcodes_pkey ON public.product_barcodes USING btree (id)`
- `product_barcodes.product_barcodes_product_id_idx`: `CREATE INDEX product_barcodes_product_id_idx ON public.product_barcodes USING btree (product_id)`
- `products.idx_products_active`: `CREATE INDEX idx_products_active ON public.products USING btree (active)`
- `products.idx_products_barcode`: `CREATE INDEX idx_products_barcode ON public.products USING btree (barcode)`
- `products.idx_products_category`: `CREATE INDEX idx_products_category ON public.products USING btree (category_id)`
- `products.idx_products_name`: `CREATE INDEX idx_products_name ON public.products USING btree (name)`
- `products.idx_products_updated_at_id`: `CREATE INDEX idx_products_updated_at_id ON public.products USING btree (updated_at, id)`
- `products.products_barcode_key`: `CREATE UNIQUE INDEX products_barcode_key ON public.products USING btree (barcode)`
- `products.products_pkey`: `CREATE UNIQUE INDEX products_pkey ON public.products USING btree (id)`
- `return_items.idx_return_items_return`: `CREATE INDEX idx_return_items_return ON public.return_items USING btree (return_id)`
- `return_items.idx_return_items_sale_item`: `CREATE INDEX idx_return_items_sale_item ON public.return_items USING btree (sale_item_id)`
- `return_items.return_items_pkey`: `CREATE UNIQUE INDEX return_items_pkey ON public.return_items USING btree (id)`
- `returns.idx_returns_created_at`: `CREATE INDEX idx_returns_created_at ON public.returns USING btree (created_at DESC)`
- `returns.idx_returns_sale_created`: `CREATE INDEX idx_returns_sale_created ON public.returns USING btree (sale_id, created_at DESC)`
- `returns.returns_pkey`: `CREATE UNIQUE INDEX returns_pkey ON public.returns USING btree (id)`
- `role_permissions.role_permissions_pkey`: `CREATE UNIQUE INDEX role_permissions_pkey ON public.role_permissions USING btree (role_id, permission_id)`
- `roles.roles_name_key`: `CREATE UNIQUE INDEX roles_name_key ON public.roles USING btree (name)`
- `roles.roles_pkey`: `CREATE UNIQUE INDEX roles_pkey ON public.roles USING btree (id)`
- `sale_items.idx_sale_items_product`: `CREATE INDEX idx_sale_items_product ON public.sale_items USING btree (product_id)`
- `sale_items.idx_sale_items_product_sale`: `CREATE INDEX idx_sale_items_product_sale ON public.sale_items USING btree (sale_id, id) WHERE ((item_type)::text = 'product'::text)`
- `sale_items.idx_sale_items_sale`: `CREATE INDEX idx_sale_items_sale ON public.sale_items USING btree (sale_id)`
- `sale_items.sale_items_pkey`: `CREATE UNIQUE INDEX sale_items_pkey ON public.sale_items USING btree (id)`
- `sale_revisions.idx_sale_revisions_sale_time`: `CREATE INDEX idx_sale_revisions_sale_time ON public.sale_revisions USING btree (sale_id, changed_at DESC)`
- `sale_revisions.sale_revisions_pkey`: `CREATE UNIQUE INDEX sale_revisions_pkey ON public.sale_revisions USING btree (id)`
- `sale_revisions.sale_revisions_sale_id_revision_no_key`: `CREATE UNIQUE INDEX sale_revisions_sale_id_revision_no_key ON public.sale_revisions USING btree (sale_id, revision_no)`
- `sales.idx_sales_active_created_at`: `CREATE INDEX idx_sales_active_created_at ON public.sales USING btree (created_at DESC) WHERE ((status)::text <> 'cancelled'::text)`
- `sales.idx_sales_created_at`: `CREATE INDEX idx_sales_created_at ON public.sales USING btree (created_at DESC)`
- `sales.idx_sales_customer`: `CREATE INDEX idx_sales_customer ON public.sales USING btree (customer_id)`
- `sales.idx_sales_invoice`: `CREATE INDEX idx_sales_invoice ON public.sales USING btree (invoice_number)`
- `sales.idx_sales_status`: `CREATE INDEX idx_sales_status ON public.sales USING btree (status)`
- `sales.idx_sales_updated_at`: `CREATE INDEX idx_sales_updated_at ON public.sales USING btree (updated_at DESC)`
- `sales.sales_invoice_number_key`: `CREATE UNIQUE INDEX sales_invoice_number_key ON public.sales USING btree (invoice_number)`
- `sales.sales_pkey`: `CREATE UNIQUE INDEX sales_pkey ON public.sales USING btree (id)`
- `stock_movements.idx_stock_movements_product_time`: `CREATE INDEX idx_stock_movements_product_time ON public.stock_movements USING btree (product_id, created_at DESC)`
- `stock_movements.idx_stock_movements_reference`: `CREATE INDEX idx_stock_movements_reference ON public.stock_movements USING btree (reference_type, reference_id)`
- `stock_movements.stock_movements_pkey`: `CREATE UNIQUE INDEX stock_movements_pkey ON public.stock_movements USING btree (id)`
- `store_settings.store_settings_pkey`: `CREATE UNIQUE INDEX store_settings_pkey ON public.store_settings USING btree (id)`
- `supplier_debts.idx_supplier_debts_supplier`: `CREATE INDEX idx_supplier_debts_supplier ON public.supplier_debts USING btree (supplier_id, created_at)`
- `supplier_debts.supplier_debts_pkey`: `CREATE UNIQUE INDEX supplier_debts_pkey ON public.supplier_debts USING btree (id)`
- `supplier_payments.idx_supplier_payments_supplier`: `CREATE INDEX idx_supplier_payments_supplier ON public.supplier_payments USING btree (supplier_id, created_at)`
- `supplier_payments.supplier_payments_pkey`: `CREATE UNIQUE INDEX supplier_payments_pkey ON public.supplier_payments USING btree (id)`
- `suppliers.idx_suppliers_name`: `CREATE INDEX idx_suppliers_name ON public.suppliers USING btree (name)`
- `suppliers.suppliers_pkey`: `CREATE UNIQUE INDEX suppliers_pkey ON public.suppliers USING btree (id)`
- `sync_events.idx_sync_events_created`: `CREATE INDEX idx_sync_events_created ON public.sync_events USING btree (created_at DESC)`
- `sync_events.idx_sync_events_store_entity`: `CREATE INDEX idx_sync_events_store_entity ON public.sync_events USING btree (store_id, entity_type, entity_id)`
- `sync_events.idx_sync_events_store_sequence`: `CREATE INDEX idx_sync_events_store_sequence ON public.sync_events USING btree (store_id, sequence)`
- `sync_events.idx_sync_events_user_created`: `CREATE INDEX idx_sync_events_user_created ON public.sync_events USING btree (user_id, created_at DESC)`
- `sync_events.sync_events_operation_unique`: `CREATE UNIQUE INDEX sync_events_operation_unique ON public.sync_events USING btree (store_id, device_id, operation_id)`
- `sync_events.sync_events_pkey`: `CREATE UNIQUE INDEX sync_events_pkey ON public.sync_events USING btree (id)`
- `sync_events.sync_events_sequence_unique`: `CREATE UNIQUE INDEX sync_events_sequence_unique ON public.sync_events USING btree (store_id, sequence)`
- `sync_store_bootstrap_barriers.sync_store_bootstrap_barriers_pkey`: `CREATE UNIQUE INDEX sync_store_bootstrap_barriers_pkey ON public.sync_store_bootstrap_barriers USING btree (store_id)`
- `sync_store_sequences.sync_store_sequences_pkey`: `CREATE UNIQUE INDEX sync_store_sequences_pkey ON public.sync_store_sequences USING btree (store_id)`
- `units.units_name_key`: `CREATE UNIQUE INDEX units_name_key ON public.units USING btree (name)`
- `units.units_pkey`: `CREATE UNIQUE INDEX units_pkey ON public.units USING btree (id)`
- `user_roles.user_roles_pkey`: `CREATE UNIQUE INDEX user_roles_pkey ON public.user_roles USING btree (user_id, role_id)`
- `users.users_pkey`: `CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)`
- `users.users_username_key`: `CREATE UNIQUE INDEX users_username_key ON public.users USING btree (username)`

## جداول المزامنة والنسخ

- `sync_events`: مغلفات أحداث Relay؛ تعليق الجدول يحدد PostgreSQL في Windows كمصدر الحقيقة التشغيلي.
- `sync_store_sequences`: تخصيص تسلسل لكل متجر.
- `sync_store_bootstrap_barriers`: حاجز قصير الأجل أثناء مطابقة outbox الكمبيوتر ولقطة الهاتف.
- `cloud_store_snapshots.payload` و`cloud_snapshot_upload_chunks.payload` و`sync_events.payload` أعمدة `jsonb`؛ محتوياتها قابلة للقراءة من داخل Postgres وليست مشفرة على مستوى التطبيق.
- `cloud_pairing_codes` يخزن `code_hash` وليس الرمز الأصلي وفق بنية الجدول.
- `cloud_installation_credentials.secret_ciphertext` يحوي اعتماد تثبيت مشفراً تطبيقياً، لكنه لا يشفر payloads الخاصة بالمتجر.
- `sync_inbox` جدول محلي في PostgreSQL الكمبيوتر (migration محلية `040_sync_inbox.sql`)، وليس جدول Supabase. يستخدمه PR هذا لحفظ حالة الأحداث الواردة والفاشلة.

لرؤية الأحداث الفاشلة محلياً بعد تطبيق migration `040_sync_inbox.sql`:

```sql
SELECT sequence, source_device_id, operation_id, entity_type, event_type,
       attempts, next_attempt_at, last_error, received_at
FROM sync_inbox
WHERE status = 'failed'
ORDER BY sequence;
```

## معنى «المزامنة المشفرة» بدقة

**الوصف الحالي: TLS أثناء النقل، وليس تشفيراً طرفياً E2E لبيانات المتجر.**

1. الاتصال بين الكمبيوتر/الهاتف وSupabase يتم عبر HTTPS/TLS، فيحمي النقل من التنصت والتعديل على الشبكة.
2. HMAC في الطلبات الموقعة يثبت امتلاك المفتاح وسلامة الطلب؛ لا يخفي محتوى الطلب.
3. Nonce يمنع إعادة استخدام بعض الطلبات الموقعة، لكنه ليس تشفيراً.
4. قيمة اعتماد تثبيت Windows في `cloud_installation_credentials.secret_ciphertext` تُشفّر بـAES-256-GCM داخل Edge Function بمفتاح مشتق من `service_role`. هذا تشفير لسر الاعتماد فقط.
5. حمولات `sync_events.payload` و`cloud_store_snapshots.payload` و`cloud_snapshot_upload_chunks.payload` هي JSONB، وEdge Function تقرأها وتتحقق منها وتكتبها. لذلك تستطيع بيئة Supabase (Postgres وEdge Functions ذات الصلاحية) رؤية بيانات العمليات واللقطات بصيغتها المفهومة.
6. تستطيع Supabase كذلك رؤية metadata مثل store/device IDs، التسلسل، التوقيت، نوع العملية، ومعلومات الجلسات والاعتمادات اللازمة للتشغيل.
7. تشفير الأقراص أو النسخ الاحتياطية على مستوى البنية التحتية، إن كان مفعّلاً، لا يساوي E2E؛ الخدمة التي تملك صلاحية قاعدة البيانات تستطيع قراءة النص الواضح.

**لا يوجد دليل في الكود الحالي على تشفير حمولة الأعمال بمفتاح لا تملكه Supabase.** لذلك لن نصف المزامنة الحالية بأنها E2E. الوصول إلى E2E مستقبلاً يتطلب مفاتيح طرفية محفوظة على الكمبيوتر والهاتف، تشفير payload قبل الإرسال، إدارة وتدوير المفاتيح، وتمكين الكمبيوتر من فك التشفير والتنفيذ. هذا خارج نطاق أول PR.

## جرد جداول `public`

### `public.sync_events`

- RLS: مفعّل
- الوصف: Immutable mobile sync relay envelopes only. Windows PostgreSQL remains the operational source of truth.
- PK: `id`
- FK `sync_events_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `sync_events_store_registry_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `store_id` — `uuid` NOT NULL
  - `device_id` — `character varying` NOT NULL
  - `operation_id` — `character varying` NOT NULL
  - `sequence` — `bigint` NOT NULL
  - `entity_type` — `character varying` NOT NULL
  - `entity_id` — `character varying` NULL
  - `event_type` — `character varying` NOT NULL
  - `schema_version` — `integer` NOT NULL DEFAULT `1`
  - `aggregate_version` — `bigint` NULL
  - `payload` — `jsonb` NOT NULL
  - `actor_user_id` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `received_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `user_id` — `uuid` NULL
  - `result` — `jsonb` NULL
  - `applied_at` — `timestamp with time zone` NULL

### `public.sync_store_sequences`

- RLS: مفعّل
- الوصف: Per-store relay cursor allocator; sequence values are assigned in Supabase, never by clients.
- PK: `store_id`
- FK `sync_store_sequences_store_registry_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `last_sequence` — `bigint` NOT NULL DEFAULT `0` CHECK `last_sequence >= 0`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.sync_store_bootstrap_barriers`

- RLS: مفعّل
- الوصف: Short-lived per-store bootstrap barrier used while reconciling the Windows outbox and mobile snapshot.
- PK: `store_id`
- FK `sync_store_bootstrap_barriers_store_registry_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `active_token` — `text` NULL
  - `expires_at` — `timestamp with time zone` NULL
  - `started_sequence` — `bigint` NOT NULL DEFAULT `0` CHECK `started_sequence >= 0`
  - `started_at` — `timestamp with time zone` NULL
  - `completed_at` — `timestamp with time zone` NULL
  - `aborted_at` — `timestamp with time zone` NULL
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `expected_snapshot_version` — `bigint` NOT NULL DEFAULT `0`

### `public.cloud_store_config`

- RLS: مفعّل
- PK: `singleton`
- الأعمدة:
  - `singleton` — `boolean` NOT NULL DEFAULT `true` CHECK `singleton = true`
  - `store_id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_accounts`

- RLS: مفعّل
- PK: `source_user_id`
- FK `cloud_sessions_store_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- FK `cloud_accounts_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_mobile_push_tokens_source_user_id_fkey`: `source_user_id` → `public.cloud_accounts` (`source_user_id`)
- FK `cloud_sessions_source_user_id_fkey`: `source_user_id` → `public.cloud_accounts` (`source_user_id`)
- FK `cloud_pairing_codes_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- FK `cloud_devices_store_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- FK `cloud_mobile_push_tokens_store_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- الأعمدة:
  - `source_user_id` — `uuid` NOT NULL
  - `username` — `character varying` NOT NULL
  - `display_name` — `character varying` NOT NULL
  - `password_hash` — `text` NOT NULL
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `roles` — `jsonb` NOT NULL DEFAULT `'[]'::jsonb`
  - `permissions` — `jsonb` NOT NULL DEFAULT `'[]'::jsonb`
  - `source_updated_at` — `timestamp with time zone` NOT NULL
  - `synced_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `store_id` — `uuid` NOT NULL

### `public.cloud_sessions`

- RLS: مفعّل
- PK: `id`
- FK `cloud_sessions_store_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- FK `cloud_sessions_source_user_id_fkey`: `source_user_id` → `public.cloud_accounts` (`source_user_id`)
- FK `cloud_sessions_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `source_user_id` — `uuid` NOT NULL
  - `access_token_hash` — `text` NOT NULL
  - `refresh_token_hash` — `text` NOT NULL
  - `expires_at` — `timestamp with time zone` NOT NULL
  - `refresh_expires_at` — `timestamp with time zone` NOT NULL
  - `revoked_at` — `timestamp with time zone` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `last_seen_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `store_id` — `uuid` NOT NULL
  - `device_id` — `text` NOT NULL

### `public.cloud_login_attempts`

- RLS: مفعّل
- PK: `username_key`
- الأعمدة:
  - `username_key` — `text` NOT NULL
  - `failed_count` — `integer` NOT NULL DEFAULT `0` CHECK `failed_count >= 0`
  - `window_started_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `blocked_until` — `timestamp with time zone` NULL
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_store_snapshots`

- RLS: مفعّل
- PK: `store_id`
- FK `cloud_store_snapshots_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `payload` — `jsonb` NOT NULL
  - `snapshot_version` — `bigint` NOT NULL DEFAULT `1`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_sync_state`

- RLS: مفعّل
- PK: `singleton`
- الأعمدة:
  - `singleton` — `boolean` NOT NULL DEFAULT `true` CHECK `singleton = true`
  - `last_applied_sequence` — `bigint` NOT NULL DEFAULT `0` CHECK `last_applied_sequence >= 0`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_mobile_push_tokens`

- RLS: مفعّل
- PK: `id`
- FK `cloud_mobile_push_tokens_source_user_id_fkey`: `source_user_id` → `public.cloud_accounts` (`source_user_id`)
- FK `cloud_mobile_push_tokens_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_mobile_push_tokens_store_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `store_id` — `uuid` NOT NULL
  - `device_id` — `text` NOT NULL
  - `source_user_id` — `uuid` NOT NULL
  - `fcm_token` — `text` NOT NULL
  - `platform` — `text` NOT NULL DEFAULT `'android'::text` CHECK `platform = 'android'::text`
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_stores`

- RLS: مفعّل
- PK: `store_id`
- FK `cloud_installation_credentials_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_user_permissions_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_installation_rekey_requests_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_devices_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_pairing_codes_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_store_sync_state_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_accounts_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_sessions_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_mobile_push_tokens_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_store_snapshots_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `sync_events_store_registry_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `sync_store_sequences_store_registry_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `sync_store_bootstrap_barriers_store_registry_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `store_key` — `text` NOT NULL CHECK `length(store_key) >= 2 AND length(store_key) <= 160`
  - `display_name` — `text` NOT NULL CHECK `length(btrim(display_name)) >= 2 AND length(btrim(display_name)) <= 160`
  - `installation_id` — `uuid` NULL
  - `owner_source_user_id` — `uuid` NULL
  - `status` — `text` NOT NULL DEFAULT `'active'::text` CHECK `status = ANY (ARRAY['pending'::text, 'active'::text, 'suspended'::text, 'archived'::text])`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `registered_at` — `timestamp with time zone` NULL

### `public.cloud_devices`

- RLS: مفعّل
- PK: `store_id`, `device_id`
- FK `cloud_devices_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- FK `cloud_devices_store_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `device_id` — `text` NOT NULL
  - `source_user_id` — `uuid` NOT NULL
  - `platform` — `text` NOT NULL DEFAULT `'android'::text`
  - `app_version` — `text` NULL
  - `status` — `text` NOT NULL DEFAULT `'pending'::text` CHECK `status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'revoked'::text])`
  - `first_seen_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `last_seen_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `requested_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `decided_at` — `timestamp with time zone` NULL
  - `decided_by` — `uuid` NULL
  - `decision_note` — `text` NULL

### `public.cloud_store_sync_state`

- RLS: مفعّل
- PK: `store_id`
- FK `cloud_store_sync_state_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `last_applied_sequence` — `bigint` NOT NULL DEFAULT `0` CHECK `last_applied_sequence >= 0`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.roles`

- RLS: مفعّل
- PK: `id`
- FK `role_permissions_role_id_fkey`: `role_id` → `public.roles` (`id`)
- FK `user_roles_role_id_fkey`: `role_id` → `public.roles` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `name` — `character varying` NOT NULL
  - `description` — `text` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.permissions`

- RLS: مفعّل
- PK: `id`
- FK `role_permissions_permission_id_fkey`: `permission_id` → `public.permissions` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `code` — `character varying` NOT NULL
  - `description` — `text` NULL

### `public.users`

- RLS: مفعّل
- PK: `id`
- FK `favorite_products_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `auth_sessions_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `audit_logs_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `customer_payments_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `sync_events_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `expenses_cancelled_by_fkey`: `cancelled_by` → `public.users` (`id`)
- FK `sale_revisions_changed_by_fkey`: `changed_by` → `public.users` (`id`)
- FK `suppliers_created_by_fkey`: `created_by` → `public.users` (`id`)
- FK `supplier_debts_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `supplier_payments_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `mobile_push_tokens_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `cloud_store_identity_owner_user_id_fkey`: `owner_user_id` → `public.users` (`id`)
- FK `user_roles_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `sales_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `sales_cancelled_by_fkey`: `cancelled_by` → `public.users` (`id`)
- FK `stock_movements_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `payments_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `returns_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `cash_sessions_opened_by_fkey`: `opened_by` → `public.users` (`id`)
- FK `cash_sessions_closed_by_fkey`: `closed_by` → `public.users` (`id`)
- FK `cash_movements_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `expenses_user_id_fkey`: `user_id` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `name` — `character varying` NOT NULL
  - `username` — `character varying` NOT NULL
  - `password_hash` — `text` NULL
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `last_login_at` — `timestamp with time zone` NULL
  - `password_changed_at` — `timestamp with time zone` NULL

### `public.user_roles`

- RLS: مفعّل
- PK: `user_id`, `role_id`
- FK `user_roles_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `user_roles_role_id_fkey`: `role_id` → `public.roles` (`id`)
- الأعمدة:
  - `user_id` — `uuid` NOT NULL
  - `role_id` — `uuid` NOT NULL

### `public.role_permissions`

- RLS: مفعّل
- PK: `role_id`, `permission_id`
- FK `role_permissions_permission_id_fkey`: `permission_id` → `public.permissions` (`id`)
- FK `role_permissions_role_id_fkey`: `role_id` → `public.roles` (`id`)
- الأعمدة:
  - `role_id` — `uuid` NOT NULL
  - `permission_id` — `uuid` NOT NULL

### `public.categories`

- RLS: مفعّل
- PK: `id`
- FK `products_category_id_fkey`: `category_id` → `public.categories` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `name` — `character varying` NOT NULL
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.units`

- RLS: مفعّل
- PK: `id`
- FK `products_unit_id_fkey`: `unit_id` → `public.units` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `name` — `character varying` NOT NULL
  - `symbol` — `character varying` NULL
  - `active` — `boolean` NOT NULL DEFAULT `true`

### `public.products`

- RLS: مفعّل
- الوصف: Operational store catalog. Shared source of truth for Windows and Android clients.
- PK: `id`
- FK `product_barcodes_product_id_fkey`: `product_id` → `public.products` (`id`)
- FK `sale_items_product_id_fkey`: `product_id` → `public.products` (`id`)
- FK `stock_movements_product_id_fkey`: `product_id` → `public.products` (`id`)
- FK `return_items_product_id_fkey`: `product_id` → `public.products` (`id`)
- FK `favorite_products_product_id_fkey`: `product_id` → `public.products` (`id`)
- FK `products_category_id_fkey`: `category_id` → `public.categories` (`id`)
- FK `products_unit_id_fkey`: `unit_id` → `public.units` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `barcode` — `character varying` NULL
  - `name` — `character varying` NOT NULL
  - `category_id` — `uuid` NULL
  - `unit_id` — `uuid` NULL
  - `purchase_price` — `numeric` NOT NULL DEFAULT `0` CHECK `purchase_price >= 0::numeric`
  - `sale_price` — `numeric` NOT NULL DEFAULT `0` CHECK `sale_price >= 0::numeric`
  - `current_stock` — `numeric` NOT NULL DEFAULT `0` CHECK `current_stock >= 0::numeric`
  - `minimum_stock` — `numeric` NOT NULL DEFAULT `0` CHECK `minimum_stock >= 0::numeric`
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.customers`

- RLS: مفعّل
- PK: `id`
- FK `returns_customer_id_fkey`: `customer_id` → `public.customers` (`id`)
- FK `customer_payments_customer_id_fkey`: `customer_id` → `public.customers` (`id`)
- FK `sales_customer_id_fkey`: `customer_id` → `public.customers` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `name` — `character varying` NOT NULL DEFAULT `'زبون'::character varying`
  - `phone` — `character varying` NULL
  - `address` — `text` NULL
  - `note` — `text` NULL
  - `is_default` — `boolean` NOT NULL DEFAULT `false`
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.sales`

- RLS: مفعّل
- الوصف: Operational store sales. Shared source of truth for Windows and Android clients.
- PK: `id`
- FK `sales_cancelled_by_fkey`: `cancelled_by` → `public.users` (`id`)
- FK `sale_revisions_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `customer_payments_source_sale_id_fkey`: `source_sale_id` → `public.sales` (`id`)
- FK `customer_payment_allocations_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `returns_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `payments_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `sales_customer_id_fkey`: `customer_id` → `public.customers` (`id`)
- FK `sales_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `sale_items_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `invoice_number` — `character varying` NOT NULL
  - `customer_id` — `uuid` NULL
  - `user_id` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `payment_method` — `character varying` NOT NULL DEFAULT `'cash'::character varying`
  - `subtotal` — `numeric` NOT NULL DEFAULT `0` CHECK `subtotal >= 0::numeric`
  - `discount` — `numeric` NOT NULL DEFAULT `0` CHECK `discount >= 0::numeric`
  - `total` — `numeric` NOT NULL DEFAULT `0` CHECK `total >= 0::numeric`
  - `paid` — `numeric` NOT NULL DEFAULT `0` CHECK `paid >= 0::numeric`
  - `change_amount` — `numeric` NOT NULL DEFAULT `0` CHECK `change_amount >= 0::numeric`
  - `status` — `character varying` NOT NULL DEFAULT `'completed'::character varying` CHECK `status::text = ANY (ARRAY['completed'::character varying, 'cancelled'::character varying, 'partially_returned'::character varying, 'returned'::character varying]::text[])`
  - `cancelled_at` — `timestamp with time zone` NULL
  - `cancelled_by` — `uuid` NULL
  - `cancel_reason` — `text` NULL
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.sale_items`

- RLS: مفعّل
- PK: `id`
- FK `return_items_sale_item_id_fkey`: `sale_item_id` → `public.sale_items` (`id`)
- FK `sale_items_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `sale_items_product_id_fkey`: `product_id` → `public.products` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `sale_id` — `uuid` NOT NULL
  - `product_id` — `uuid` NULL
  - `product_name` — `character varying` NOT NULL
  - `barcode` — `character varying` NULL
  - `unit_price` — `numeric` NOT NULL DEFAULT `0` CHECK `unit_price >= 0::numeric`
  - `purchase_price` — `numeric` NOT NULL DEFAULT `0` CHECK `purchase_price >= 0::numeric`
  - `quantity` — `numeric` NOT NULL CHECK `quantity > 0::numeric`
  - `line_total` — `numeric` NOT NULL DEFAULT `0` CHECK `line_total >= 0::numeric`
  - `item_type` — `character varying` NOT NULL DEFAULT `'product'::character varying` CHECK `item_type::text = ANY (ARRAY['product'::character varying, 'direct_amount'::character varying]::text[])`

### `public.payments`

- RLS: مفعّل
- PK: `id`
- FK `payments_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `payments_user_id_fkey`: `user_id` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `sale_id` — `uuid` NOT NULL
  - `method` — `character varying` NOT NULL
  - `amount` — `numeric` NOT NULL CHECK `amount >= 0::numeric`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `user_id` — `uuid` NULL

### `public.stock_movements`

- RLS: مفعّل
- PK: `id`
- FK `stock_movements_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `stock_movements_product_id_fkey`: `product_id` → `public.products` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `product_id` — `uuid` NOT NULL
  - `type` — `character varying` NOT NULL
  - `quantity` — `numeric` NOT NULL CHECK `quantity <> 0::numeric`
  - `reference_type` — `character varying` NULL
  - `reference_id` — `uuid` NULL
  - `note` — `text` NULL
  - `user_id` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.returns`

- RLS: مفعّل
- PK: `id`
- FK `returns_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `returns_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `returns_customer_id_fkey`: `customer_id` → `public.customers` (`id`)
- FK `return_items_return_id_fkey`: `return_id` → `public.returns` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `sale_id` — `uuid` NOT NULL
  - `customer_id` — `uuid` NULL
  - `user_id` — `uuid` NULL
  - `reason` — `text` NULL
  - `total` — `numeric` NOT NULL DEFAULT `0` CHECK `total >= 0::numeric`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.return_items`

- RLS: مفعّل
- PK: `id`
- FK `return_items_return_id_fkey`: `return_id` → `public.returns` (`id`)
- FK `return_items_sale_item_id_fkey`: `sale_item_id` → `public.sale_items` (`id`)
- FK `return_items_product_id_fkey`: `product_id` → `public.products` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `return_id` — `uuid` NOT NULL
  - `sale_item_id` — `uuid` NOT NULL
  - `product_id` — `uuid` NULL
  - `quantity` — `numeric` NOT NULL CHECK `quantity > 0::numeric`
  - `unit_price` — `numeric` NOT NULL DEFAULT `0`
  - `line_total` — `numeric` NOT NULL DEFAULT `0`
  - `refund_total` — `numeric` NOT NULL DEFAULT `0` CHECK `refund_total >= 0::numeric`

### `public.cash_sessions`

- RLS: مفعّل
- PK: `id`
- FK `cash_sessions_closed_by_fkey`: `closed_by` → `public.users` (`id`)
- FK `cash_movements_session_id_fkey`: `session_id` → `public.cash_sessions` (`id`)
- FK `cash_sessions_opened_by_fkey`: `opened_by` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `opened_by` — `uuid` NULL
  - `opened_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `opening_balance` — `numeric` NOT NULL DEFAULT `0` CHECK `opening_balance >= 0::numeric`
  - `closed_by` — `uuid` NULL
  - `closed_at` — `timestamp with time zone` NULL
  - `closing_balance` — `numeric` NULL CHECK `closing_balance IS NULL OR closing_balance >= 0::numeric`
  - `status` — `character varying` NOT NULL DEFAULT `'open'::character varying` CHECK `status::text = ANY (ARRAY['open'::character varying, 'closed'::character varying]::text[])`
  - `expected_balance` — `numeric` NULL CHECK `expected_balance IS NULL OR expected_balance >= 0::numeric`
  - `difference` — `numeric` NULL
  - `closing_note` — `text` NULL

### `public.cash_movements`

- RLS: مفعّل
- PK: `id`
- FK `cash_movements_session_id_fkey`: `session_id` → `public.cash_sessions` (`id`)
- FK `cash_movements_user_id_fkey`: `user_id` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `session_id` — `uuid` NULL
  - `type` — `character varying` NOT NULL
  - `amount` — `numeric` NOT NULL CHECK `amount >= 0::numeric`
  - `reference_type` — `character varying` NULL
  - `reference_id` — `uuid` NULL
  - `note` — `text` NULL
  - `user_id` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.expenses`

- RLS: مفعّل
- PK: `id`
- FK `expenses_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `expenses_cancelled_by_fkey`: `cancelled_by` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `amount` — `numeric` NOT NULL CHECK `amount >= 0::numeric`
  - `category` — `character varying` NOT NULL
  - `note` — `text` NULL
  - `user_id` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `status` — `character varying` NOT NULL DEFAULT `'active'::character varying` CHECK `status::text = ANY (ARRAY['active'::character varying, 'cancelled'::character varying]::text[])`
  - `cancelled_at` — `timestamp with time zone` NULL
  - `cancelled_by` — `uuid` NULL
  - `cancel_reason` — `text` NULL
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.favorite_products`

- RLS: مفعّل
- PK: `user_id`, `product_id`
- FK `favorite_products_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `favorite_products_product_id_fkey`: `product_id` → `public.products` (`id`)
- الأعمدة:
  - `user_id` — `uuid` NOT NULL
  - `product_id` — `uuid` NOT NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.store_settings`

- RLS: مفعّل
- PK: `id`
- الأعمدة:
  - `id` — `smallint` NOT NULL DEFAULT `1` CHECK `id = 1`
  - `store_name` — `character varying` NULL
  - `phone` — `character varying` NULL
  - `address` — `text` NULL
  - `currency` — `character varying` NOT NULL DEFAULT `'DZD'::character varying`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `opening_hours` — `character varying` NULL
  - `is_open` — `boolean` NOT NULL DEFAULT `true`
  - `stagnant_days` — `integer` NOT NULL DEFAULT `30` CHECK `stagnant_days >= 30 AND stagnant_days <= 3650`
  - `stagnant_min_profit_percent` — `numeric` NOT NULL DEFAULT `5` CHECK `stagnant_min_profit_percent >= 0::numeric AND stagnant_min_profit_percent <= 100::numeric`
  - `stagnant_discount_first` — `numeric` NOT NULL DEFAULT `10` CHECK `stagnant_discount_first >= 0::numeric AND stagnant_discount_first <= 100::numeric`
  - `stagnant_discount_second` — `numeric` NOT NULL DEFAULT `15` CHECK `stagnant_discount_second >= 0::numeric AND stagnant_discount_second <= 100::numeric`
  - `stagnant_discount_third` — `numeric` NOT NULL DEFAULT `20` CHECK `stagnant_discount_third >= 0::numeric AND stagnant_discount_third <= 100::numeric`
  - `zakat_nisab` — `numeric` NOT NULL DEFAULT `1800000`
  - `zakat_rate` — `numeric` NOT NULL DEFAULT `2.5`
  - `zakat_hawl_days` — `integer` NOT NULL DEFAULT `354`
  - `zakat_start_date` — `date` NULL
  - `invoice_footer` — `text` NULL

### `public.print_settings`

- RLS: مفعّل
- PK: `id`
- الأعمدة:
  - `id` — `smallint` NOT NULL DEFAULT `1` CHECK `id = 1`
  - `settings` — `jsonb` NOT NULL DEFAULT `'{}'::jsonb`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.product_barcodes`

- RLS: مفعّل
- PK: `id`
- FK `product_barcodes_product_id_fkey`: `product_id` → `public.products` (`id`)
- الأعمدة:
  - `id` — `bigint` NOT NULL DEFAULT `nextval('product_barcodes_id_seq'::regclass)`
  - `product_id` — `uuid` NOT NULL
  - `barcode` — `text` NOT NULL CHECK `length(TRIM(BOTH FROM barcode)) > 0`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.auth_sessions`

- RLS: مفعّل
- PK: `id`
- FK `auth_sessions_user_id_fkey`: `user_id` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `user_id` — `uuid` NOT NULL
  - `token_hash` — `text` NOT NULL
  - `expires_at` — `timestamp with time zone` NOT NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `last_seen_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.audit_logs`

- RLS: مفعّل
- PK: `id`
- FK `audit_logs_user_id_fkey`: `user_id` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `user_id` — `uuid` NULL
  - `action` — `character varying` NOT NULL
  - `entity_type` — `character varying` NULL
  - `entity_id` — `uuid` NULL
  - `payload` — `jsonb` NOT NULL DEFAULT `'{}'::jsonb`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `request_id` — `character varying` NULL

### `public.customer_payments`

- RLS: مفعّل
- PK: `id`
- FK `customer_payments_source_sale_id_fkey`: `source_sale_id` → `public.sales` (`id`)
- FK `customer_payments_customer_id_fkey`: `customer_id` → `public.customers` (`id`)
- FK `customer_payment_allocations_customer_payment_id_fkey`: `customer_payment_id` → `public.customer_payments` (`id`)
- FK `customer_payments_user_id_fkey`: `user_id` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `customer_id` — `uuid` NOT NULL
  - `amount` — `numeric` NOT NULL CHECK `amount > 0::numeric`
  - `note` — `text` NULL
  - `user_id` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `source_sale_id` — `uuid` NULL

### `public.customer_payment_allocations`

- RLS: مفعّل
- PK: `id`
- FK `customer_payment_allocations_customer_payment_id_fkey`: `customer_payment_id` → `public.customer_payments` (`id`)
- FK `customer_payment_allocations_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `customer_payment_id` — `uuid` NOT NULL
  - `sale_id` — `uuid` NOT NULL
  - `amount` — `numeric` NOT NULL CHECK `amount > 0::numeric`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.auth_login_attempts`

- RLS: مفعّل
- PK: `username`, `client_ip`
- الأعمدة:
  - `username` — `character varying` NOT NULL
  - `client_ip` — `character varying` NOT NULL
  - `failed_count` — `integer` NOT NULL DEFAULT `0`
  - `first_failed_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `blocked_until` — `timestamp with time zone` NULL
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.sale_revisions`

- RLS: مفعّل
- PK: `id`
- FK `sale_revisions_sale_id_fkey`: `sale_id` → `public.sales` (`id`)
- FK `sale_revisions_changed_by_fkey`: `changed_by` → `public.users` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `sale_id` — `uuid` NOT NULL
  - `revision_no` — `integer` NOT NULL CHECK `revision_no > 0`
  - `changed_by` — `uuid` NULL
  - `changed_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `reason` — `text` NULL
  - `old_payload` — `jsonb` NOT NULL
  - `new_payload` — `jsonb` NOT NULL

### `public.suppliers`

- RLS: مفعّل
- PK: `id`
- FK `supplier_debts_supplier_id_fkey`: `supplier_id` → `public.suppliers` (`id`)
- FK `suppliers_created_by_fkey`: `created_by` → `public.users` (`id`)
- FK `supplier_payments_supplier_id_fkey`: `supplier_id` → `public.suppliers` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `name` — `character varying` NOT NULL
  - `phone` — `character varying` NULL
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `created_by` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.supplier_debts`

- RLS: مفعّل
- PK: `id`
- FK `supplier_debts_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `supplier_debts_supplier_id_fkey`: `supplier_id` → `public.suppliers` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `supplier_id` — `uuid` NOT NULL
  - `amount` — `numeric` NOT NULL CHECK `amount > 0::numeric`
  - `note` — `text` NULL
  - `user_id` — `uuid` NULL
  - `status` — `character varying` NOT NULL DEFAULT `'active'::character varying` CHECK `status::text = ANY (ARRAY['active'::character varying, 'cancelled'::character varying]::text[])`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.supplier_payments`

- RLS: مفعّل
- PK: `id`
- FK `supplier_payments_user_id_fkey`: `user_id` → `public.users` (`id`)
- FK `supplier_payments_supplier_id_fkey`: `supplier_id` → `public.suppliers` (`id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `supplier_id` — `uuid` NOT NULL
  - `amount` — `numeric` NOT NULL CHECK `amount > 0::numeric`
  - `note` — `text` NULL
  - `user_id` — `uuid` NULL
  - `status` — `character varying` NOT NULL DEFAULT `'active'::character varying` CHECK `status::text = ANY (ARRAY['active'::character varying, 'cancelled'::character varying]::text[])`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.mobile_push_tokens`

- RLS: مفعّل
- PK: `id`
- FK `mobile_push_tokens_user_id_fkey`: `user_id` → `public.users` (`id`)
- الأعمدة:
  - `id` — `bigint` NOT NULL DEFAULT `nextval('mobile_push_tokens_id_seq'::regclass)`
  - `user_id` — `uuid` NULL
  - `token` — `text` NOT NULL
  - `platform` — `character varying` NOT NULL DEFAULT `'android'::character varying`
  - `active` — `boolean` NOT NULL DEFAULT `true`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_store_identity`

- RLS: مفعّل
- الوصف: Immutable local identity and cloud registration binding for this independent BazaarKolchi Windows installation.
- PK: `singleton`
- FK `cloud_store_identity_owner_user_id_fkey`: `owner_user_id` → `public.users` (`id`)
- الأعمدة:
  - `singleton` — `boolean` NOT NULL DEFAULT `true` CHECK `singleton = true`
  - `installation_id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `store_key` — `text` NULL CHECK `store_key IS NULL OR length(btrim(store_key)) >= 2 AND length(btrim(store_key)) <= 120`
  - `store_name` — `text` NULL CHECK `store_name IS NULL OR length(btrim(store_name)) >= 2 AND length(btrim(store_name)) <= 160`
  - `store_id` — `uuid` NULL
  - `owner_user_id` — `uuid` NULL
  - `registration_state` — `text` NOT NULL DEFAULT `'unregistered'::text` CHECK `registration_state = ANY (ARRAY['unregistered'::text, 'pending'::text, 'registered'::text])`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `registered_at` — `timestamp with time zone` NULL

### `public.cloud_pairing_codes`

- RLS: مفعّل
- PK: `id`
- FK `cloud_pairing_codes_account_fkey`: `store_id`, `source_user_id` → `public.cloud_accounts` (`store_id`, `source_user_id`)
- FK `cloud_pairing_codes_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `store_id` — `uuid` NOT NULL
  - `source_user_id` — `uuid` NOT NULL
  - `code_hash` — `text` NOT NULL
  - `created_by` — `uuid` NULL
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `expires_at` — `timestamp with time zone` NOT NULL
  - `used_at` — `timestamp with time zone` NULL
  - `used_device_id` — `text` NULL

### `public.cloud_request_nonces`

- RLS: مفعّل
- PK: `nonce_hash`
- الأعمدة:
  - `nonce_hash` — `text` NOT NULL CHECK `nonce_hash ~ '^[0-9a-f]{64}$'::text`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `expires_at` — `timestamp with time zone` NOT NULL

### `public.cloud_snapshot_upload_chunks`

- RLS: مفعّل
- PK: `store_id`, `bootstrap_token`, `collection`, `chunk_index`
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `bootstrap_token` — `text` NOT NULL
  - `collection` — `text` NOT NULL CHECK `collection = '__meta'::text OR (collection = ANY (ARRAY['products'::text, 'customers'::text, 'sales'::text, 'debtors'::text, 'expenses'::text, 'returns'::text, 'customerPayments'::text, 'inventoryMovements'::text, 'categories'::text, 'units'::text, 'favoriteProducts'::text, 'payments'::text, 'cashSessions'::text, 'cashMovements'::text, 'suppliers'::text, 'supplierDebts'::text, 'supplierPayments'::text, 'saleRevisions'::text, 'productBarcodes'::text, 'favorites'::text]))`
  - `chunk_index` — `integer` NOT NULL CHECK `chunk_index >= 0`
  - `chunk_count` — `integer` NOT NULL CHECK `chunk_count >= 0`
  - `payload` — `jsonb` NOT NULL
  - `payload_sha256` — `text` NOT NULL CHECK `payload_sha256 ~ '^[0-9a-f]{64}$'::text`
  - `row_count` — `integer` NOT NULL CHECK `row_count >= 0`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `clock_timestamp()`

### `public.cloud_installation_credentials`

- RLS: مفعّل
- PK: `installation_id`
- FK `cloud_installation_credentials_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `installation_id` — `uuid` NOT NULL
  - `store_id` — `uuid` NOT NULL
  - `secret_ciphertext` — `text` NOT NULL CHECK `secret_ciphertext ~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'::text`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `revoked_at` — `timestamp with time zone` NULL

### `public.cloud_install_enrollment_attempts`

- RLS: مفعّل
- PK: `ip_hash`
- الأعمدة:
  - `ip_hash` — `text` NOT NULL CHECK `ip_hash ~ '^[0-9a-f]{64}$'::text`
  - `window_started_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `attempt_count` — `integer` NOT NULL DEFAULT `0` CHECK `attempt_count >= 0`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_installation_rekey_requests`

- RLS: مفعّل
- PK: `id`
- FK `cloud_installation_rekey_requests_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `id` — `uuid` NOT NULL DEFAULT `gen_random_uuid()`
  - `store_id` — `uuid` NOT NULL
  - `installation_id` — `uuid` NOT NULL
  - `owner_source_user_id` — `uuid` NOT NULL
  - `code_hash` — `text` NOT NULL CHECK `code_hash ~ '^[0-9a-f]{64}$'::text`
  - `secret_ciphertext` — `text` NOT NULL CHECK `secret_ciphertext ~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'::text`
  - `requester_ip_hash` — `text` NOT NULL CHECK `requester_ip_hash ~ '^[0-9a-f]{64}$'::text`
  - `created_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `expires_at` — `timestamp with time zone` NOT NULL
  - `used_at` — `timestamp with time zone` NULL

### `public.cloud_installation_rekey_approval_attempts`

- RLS: مفعّل
- PK: `ip_hash`
- الأعمدة:
  - `ip_hash` — `text` NOT NULL CHECK `ip_hash ~ '^[0-9a-f]{64}$'::text`
  - `window_started_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`
  - `attempt_count` — `integer` NOT NULL DEFAULT `0` CHECK `attempt_count >= 0`
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.cloud_user_permissions`

- RLS: مفعّل
- PK: `store_id`, `source_user_id`
- FK `cloud_user_permissions_store_id_fkey`: `store_id` → `public.cloud_stores` (`store_id`)
- الأعمدة:
  - `store_id` — `uuid` NOT NULL
  - `source_user_id` — `uuid` NOT NULL
  - `permissions` — `jsonb` NOT NULL DEFAULT `'[]'::jsonb` CHECK `jsonb_typeof(permissions) = 'array'::text`
  - `updated_by` — `uuid` NULL
  - `updated_at` — `timestamp with time zone` NOT NULL DEFAULT `now()`

### `public.products_legacy_backup_20261220`

- RLS: مفعّل
- الأعمدة:
  - `id` — `uuid` NULL
  - `barcode` — `character varying` NULL
  - `name` — `character varying` NULL
  - `category_id` — `uuid` NULL
  - `unit_id` — `uuid` NULL
  - `purchase_price` — `numeric` NULL
  - `sale_price` — `numeric` NULL
  - `current_stock` — `numeric` NULL
  - `minimum_stock` — `numeric` NULL
  - `active` — `boolean` NULL
  - `created_at` — `timestamp with time zone` NULL
  - `updated_at` — `timestamp with time zone` NULL

## قيود الالتقاط

- التقرير لقطة بنيوية بتاريخ 2026-12-23، وليس تدقيقاً أمنياً كاملاً لكل جسم دالة أو كل كود Edge Function.
- لم تُقرأ بيانات العملاء أو الفواتير أو الديون أو المخزون لهذا التقرير.
- لم يتم تنفيذ أي DDL أو DML أو migration على Supabase.
- لا يشمل هذا التفريغ مخططات Supabase المُدارة مثل `auth` و`storage` و`realtime`؛ التركيز هنا على مخطط التطبيق `public`.
