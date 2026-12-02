-- Investigation artifact, NOT a migration. Not executed against any database.
-- Baseline PR #68: 1cc8b7ad7abf37a5c516f594c60c6335c2b7e308.
-- Expected values copied from the ledger; the ledger itself is unchanged.
-- Run the WHOLE file in the intended project's SQL Editor as postgres.
-- One result set, no SQL bodies/user data/keys. Export all rows to CSV.
-- History presence and name/hash agreement do NOT prove current object state.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;
WITH expected(ledger_order,version,expected_name,expected_history_sha256,source_sha256) AS (
  VALUES
    (1, '20261001000000', 'initial_schema', 'c60ca041d429dca8a4dd359e97e4bc4826ae6a293a957360a38388b734b5d7f4', '44077731dba40c426329d4730489e7f9e24892f924331efda9d9096206df9689'),
    (2, '20261006000000', 'toggle_profile_is_free', '6ec3eed74d1c9e809c9bc376e25d018762ada0bb2c598c77ec587064b2a0bb42', 'b38fa86ba2f5873c16e03c8cfa57a137805aa727465c088466ad4c32965b457a'),
    (3, '20261017000000', 'create_user_device_tokens', '9ef60a9ffa4ffe56108b2a19926f735213b1a21f82423d2bb0ee35f9f8ba2e0e', '96297b60e49ba0186145130c9612163a7b57c9d37fbb35bf4666595ae8d3b3da'),
    (4, '20261104000000', 'profile_free_until', '7873d399fb5b3b36740b9b1f4f589e84215ff75cc1a51f5e9cdb82817e356cc0', '934c37e698d86cd0c0eb300fb21b55e3fdff45d14e3dea23d39ef0b0e7df9605'),
    (5, '20261105000000', 'set_profile_is_free_atomic', '2f5614919833a90e5acc940f389e347c16050906a9b1b96e56b1f7c937973ded', 'e1ea8c3bfa79b801a7cf9ba47839980d0b3460cfd333350188f2a5f9853fcff8'),
    (6, '20261105000001', 'extend_profile_is_free', 'acd977bff7f510296a01f8278d1f5ea190c983825e68891f6b5f04c402685d0e', 'd0160fa855d3acdff2968369e3d6ab039dc532d33aba11868c9b7b5e9b49f064'),
    (7, '20261105000002', 'enable_pg_cron', '800343de7860aecc3c8c52cb03d3e35ad491081187ef4c69d5b5be79bf0531c0', '44e36fdb35162ed6892a9a02ff5a4278e4c525575dfeb23cc7841fbf1d972369'),
    (8, '20261106000000', 'auto_expire_free_status', '525d352a8cef0b7a644bd6188d3d57ee1f9d2f15e609e5df1492bebc0d75c77f', '8691ef4758a75bc454941380c8c804912b147debfb1173b4a3c718c29318c3f9'),
    (9, '20261106000001', 'schedule_auto_expire', '35ec86188100df0e86a8cc9ea7e8e7ef15677ba6fc3bfda0e5487e75908d46bc', 'ae745bd9148d58320f6e50bf8a1057bac7d2f16aa0345dc3c728790136510cbc'),
    (10, '20261111000000', 'group_management_mvp', '0ef8596bfeeb97f24b79d067b34fedde7482f46ea54761d34466cf6251b0e9d7', 'd0f1faf92ce1c427929f4078af8d60103e9bbacadfb3e7b93514256ee4111e0d'),
    (11, '20261111000001', 'restrict_profile_client_writes', '23d39b30fde92e087f99e338041b79fcbc6b8528025d5cfa754b46d9f790a936', '63fa2a53f70b19199e48fbadd24002d5caeb2ad9cb2f3715e687c385a7de251f'),
    (12, '20261118000000', 'harden_core_runtime_privileges', '6538e6f822db292aac927fe6a3576939758451b3127f2ba7d5c3bf90bd7bac41', '36fe22d61e83d4f3969eb43925348ba9052894b22ae822f9afc2b3ca68bfab3d'),
    (13, '20261107000000', 'free_end_notification_claims', '5e203d7ca07df8c3e679093d357f5a29e354404486fb39f7d509d8e28951f852', 'cc5373b6b056e94c63c911cc2d73fe9be8be434b9bbf36071ee4dc2dc554571b'),
    (14, '20261110000000', 'extend_profile_is_free_from_notification', 'cc70e8469f279f5e2fd0808fab4c7ccbd9bdcfe3c697c6301149331bb6ccadab', 'abab88749335f5b5cb44fa320bdf5971df7184ac3d6242b4424f4bab0b88f804'),
    (15, '20261117000001', 'fix_timer_lock_time_and_notification_retry', '3b53b8b65296a10a6b9ea12cb3f727f14e1effd2bb7108a9d7e69ae7720e91fc', 'd4157cbb0f6da753ff8862741925b936022115b8965f7ff19b5f7efc54565826'),
    (16, '20261117000000', 'index_group_mvp_rate_limits_window_start', '7a79cc5d78795d01abb8347af097b6c02fde8b12d7c81a406eaabf4347317483', '77d36231e04aec5030520859ce61be683c5f18385dc52c0ab60988a63e868bde'),
    (17, '20261112000000', 'member_free_notifications', '00d6256f938d18220cdff112894b42490737229a616730b46fe755265a5d01f9', '3b09e10970c6981bf3f717f4e48f22841e3d985df9b8b21b4bedcd977bb82e29'),
    (18, '20261118000001', 'harden_notification_runtime_privileges', '22c0e3f882f04ef8e9cf7739016456dd696ef28d3148765ef0f55fb3099093a2', 'd27ece9b52f907f81233523ebdb9025d7178c3c09e15bb14d591e3dbafd7d045'),
    (19, '20261113000000', 'group_chat_mvp', 'caa560693c3e496fd28c07ccb98f5ce39fa21fc1fe0e5841e6d8f559b13b7c66', 'fd91db0cd9900097c292f0ca8055dd8a358071657ef4732e6b6cf5bfddfb0fa7'),
    (20, '20261118000002', 'harden_chat_runtime_privileges', '218089120ed75721be9643f178e05450591ddc558f36292cf9de79f7893ccb7f', 'db1735c3c133c8abcb3ec5c0fd4fae0eab778ca9f32da7eab8b1228abf7164cf'),
    (21, '20261116000000', 'group_mvp_managed_archive', '66439a35188ce472cdd0500f9ca0fbfe2bbe3a383a7f734b97be404d8a53a1f9', 'dfc0f9c527cb56cd93ab325eff1ca6c27f43501446dc676987eb47a942bddce3'),
    (22, '20261118000003', 'harden_archive_runtime_privileges', 'af1754e25067bc2b8fed98b6c8b710c22f81b7214a101b6f1f6d2b615271f2f0', '4739dd5009070c51e00ddd1a88821e5e06d6acb9961339fb5c2132ecc2b01457'),
    (23, '20261121000000', 'chat_message_push_notifications', '9f0809b7934d9485f5b2ab3ca5ea15904fd47f9731464390a74126dfb164437e', 'dbb8c2293f22813825275774d9e9da0f167291be5b9a73adaa61ed63b3562f8e'),
    (24, '20261125000000', 'device_registration_recovery_foundation', NULL::text, '131fd1472c415ccfe33965946823f2a7700ca5cd6831d5682d30477faa1f2082'),
    (25, '20261126000000', 'device_registration_recovery_rpc', NULL::text, '8f2597a128962ed526dee80107e1791038abe33f79307e0fe295d7eef683a372'),
    (26, '20261127000000', 'device_verifier_gateway', NULL::text, 'b199624ebc4a782dd479f2563c01fd8997bd9e429c805975f3447461519a32fd'),
    (27, '20261128000000', 'device_auth_revocation_confirmation', NULL::text, '91d188fd40cf3c91e268eb50aae3e1a0bf89281997d653e05d5ac8e9ddef9709'),
    (28, '20261129000000', 'device_logout_recovery', NULL::text, '8694f3d6624aec3176282542f104609b25b4e69984c8721ce571053fc0ee01fc'),
    (29, '20261130000000', 'device_logout_session_fence', NULL::text, '952e0c672a35e39493bb9d102598fd83cef70711b0f43e58ed4cd007a8db21c6'),
    (30, '20261201000000', 'notification_delivery_authorization', NULL::text, '08844718d0959df5593fe99f3ec13cd9572ccce0f7bc8e4feaef32853b13463c'),
    (31, '20261202000000', 'guard_notification_and_legacy_device_sessions', NULL::text, '00acd2952e6d0a394d6836dc8a5183f62efe1c2880e3852cce2273275d903c18'),
    (32, '20261203000000', 'persist_managed_registration_rejections', NULL::text, '46986f400da19edd003733e7bc1e37ce87e8e3bfee599c0c735c11d71919f245'),
    (33, '20261204000000', 'retire_legacy_device_registration', NULL::text, '19425ae266e3f6a5310f2e9387fda07c53195af9b6f9aa2f4d0041b389ae40e4'),
    (34, '20261205000000', 'serialize_managed_registration_with_auth_revocation', NULL::text, 'f94343554d4729d2162122c220dbe34b3218d225203e52e3b7b4136506066055'),
    (35, '20261206000000', 'match_logout_recovery_scope_before_ranking', NULL::text, 'f03f08c86520971919e3d595ef3ebb9f2c57fcc0f5aae0bbb9d0d8d5917ba031'),
    (36, '20261207000000', 'record_generation_start_after_session_lock', NULL::text, 'a8ec18793c6c1c806aaf596eea8a79e533fe44be97e0b566f6fe7404c811f6ee'),
    (37, '20261208000000', 'simplify_normal_device_logout', NULL::text, 'cc8a698723e533bb7445860f196609353008089e5fb268e0a18e0c4a163cbc72'),
    (38, '20261209000000', 'unify_pending_logout_generation_guard', NULL::text, '4bdb2470e9bca217280f7e5cb4f1f61d06f8ecae540cde02a82a245638a53d75'),
    (39, '20261210000000', 'custom_free_timer', NULL::text, 'c81138d6e8d7ea06782f0622cf747cdb2b87c836345ae6cc8e8b7644fe7afad9'),
    (40, '20261211000000', 'signup_display_name', NULL::text, 'ae813dc208d2f4fd87ca1b5b80b5aed1ecffd8da4e64fc29aae6b5be100de42d'),
    (41, '20261212000000', 'restrict_profile_reads', NULL::text, '72b8137a89801230f76a3620afc3deab0689d5d2cdc95338ae3129c5962c1a3d')
), actual AS (
  SELECT version::text AS version,name::text AS name,
    count(*) OVER (PARTITION BY version) AS same_version_count,
    cardinality(statements) AS statement_count,
    encode(sha256(convert_to(to_jsonb(statements)::text,'UTF8')),'hex') AS history_sha256,
    CASE WHEN cardinality(statements)=1 THEN
      encode(sha256(convert_to(replace(statements[array_lower(statements,1)],E'\r\n',E'\n'),'UTF8')),'hex')
      ELSE NULL END AS single_statement_source_sha256
  FROM supabase_migrations.schema_migrations
)
SELECT e.ledger_order,coalesce(e.version,a.version) AS version,e.expected_name,a.name AS actual_name,
  CASE WHEN e.version IS NULL THEN 'UNKNOWN_VERSION'
       WHEN a.version IS NULL THEN 'MISSING_HISTORY'
       WHEN a.same_version_count<>1 THEN 'DUPLICATE_HISTORY'
       WHEN a.name IS DISTINCT FROM e.expected_name THEN 'NAME_MISMATCH'
       ELSE 'VERSION_NAME_MATCH' END AS identity_status,
  e.expected_history_sha256,a.history_sha256,
  CASE WHEN a.version IS NULL THEN 'MISSING_HISTORY'
       WHEN e.version IS NULL THEN 'UNKNOWN_VERSION'
       WHEN e.expected_history_sha256 IS NULL THEN 'NO_RECORDED_HISTORY_BASELINE'
       WHEN a.history_sha256 IS NOT DISTINCT FROM e.expected_history_sha256 THEN 'MATCH'
       ELSE 'MISMATCH' END AS history_hash_status,
  a.statement_count,e.source_sha256,a.single_statement_source_sha256,
  CASE WHEN a.version IS NULL THEN 'MISSING_HISTORY'
       WHEN e.version IS NULL THEN 'UNKNOWN_VERSION'
       WHEN a.statement_count=1 AND a.single_statement_source_sha256=e.source_sha256
         THEN 'SINGLE_PAYLOAD_MATCH_LF_NORMALIZED'
       ELSE 'REQUIRES_PRIVATE_STATEMENT_COMPARISON' END AS source_payload_status
FROM expected e FULL OUTER JOIN actual a ON a.version=e.version
ORDER BY e.ledger_order NULLS LAST,a.version;
ROLLBACK;

-- 1..23: history_hash_status MATCH is required against the reviewed baseline.
-- 24..41: NO_RECORDED_HISTORY_BASELINE is expected, NOT a mismatch or a pass.
-- A SINGLE_PAYLOAD_MATCH_LF_NORMALIZED independently proves the stored single
-- payload equals the ledger's Git source, allowing CRLF vs LF only. It does not
-- establish the application method, successful execution, or current object state.
-- Split statements cannot be validated by comparing sourceSha256 to history_sha256.
-- Privately export version/name/statements and compare using the actual runner's
-- statement serialization, preserving order, comments, dollar quotes and settings.
-- Never split SQL on semicolons; never replay migrations or repair history to compare.
-- SQL Editor/psql manual application does not auto-record CLI history. History can
-- be backfilled independently; compare catalogs as well. Version ordering is not
-- execution timestamps; this output deliberately orders by the ledger.
