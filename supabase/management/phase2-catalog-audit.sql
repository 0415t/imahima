-- Investigation artifact, NOT a migration. Not executed against any database.
-- Baseline: PR #68, 1cc8b7ad7abf37a5c516f594c60c6335c2b7e308.
-- Run the WHOLE file in the intended project's SQL Editor as postgres.
-- Verify project ref in Dashboard first; current_database() is not project identity.
-- Catalog reads only. No application RPC, SET ROLE, EXPLAIN ANALYZE, DDL or DML.
-- Missing permission/error means UNVERIFIED, never an empty/passing inventory.
-- A single result set keeps all sections visible in SQL Editor / CSV export.
-- Definition hashes are fingerprints, not proof of equivalence to the repository.
-- Compare with a trusted same-PG-major baseline; later migrations replace old code.
-- Application data, passwords, function bodies and arbitrary config are excluded.
-- Requires PostgreSQL 15+ for publication-schema catalog inspection.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

WITH
scope AS (
  SELECT oid, nspname, nspowner, nspacl FROM pg_namespace
  WHERE nspname IN ('public','group_mvp_private','chat_private','chat_push_private',
    'push_private','signup_private','profile_private','auth','storage','realtime')
    OR nspname LIKE '%\_private' ESCAPE '\'
),
relations AS (
  SELECT c.*, n.nspname FROM pg_class c JOIN scope n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','S','f')
),
functions AS (
  SELECT p.*, n.nspname FROM pg_proc p JOIN scope n ON n.oid=p.pronamespace
  WHERE p.prokind IN ('f','p')
),
actors AS (
  SELECT oid, rolname FROM pg_roles
  WHERE rolname IN ('anon','authenticated','service_role','authenticator')
    OR rolname LIKE 'imahima%'
),
items AS (
  SELECT '01_session'::text AS section, jsonb_build_object(
    'captured_at',transaction_timestamp(),'database',current_database(),
    'current_user',current_user,'session_user',session_user,
    'server_version',current_setting('server_version'),
    'server_encoding',current_setting('server_encoding'),
    'transaction_read_only',current_setting('transaction_read_only'),
    'cron_job_catalog',to_regclass('cron.job'),
    'cron_run_catalog',to_regclass('cron.job_run_details')) AS item
  UNION ALL
  SELECT '02_extensions', jsonb_build_object('name',e.extname,'version',e.extversion,
    'schema',n.nspname,'owner',pg_get_userbyid(e.extowner))
  FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
  UNION ALL
  SELECT '03_roles', jsonb_build_object('role',rolname,'login',rolcanlogin,
    'inherit',rolinherit,'superuser',rolsuper,'bypassrls',rolbypassrls,
    'createdb',rolcreatedb,'createrole',rolcreaterole,'replication',rolreplication)
  FROM pg_roles
  UNION ALL
  SELECT '04_role_memberships', jsonb_build_object('role',r.rolname,
    'member',u.rolname,'grantor',g.rolname,'admin_option',m.admin_option,
    'inherit_option',to_jsonb(m)->'inherit_option',
    'set_option',to_jsonb(m)->'set_option')
  FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
    JOIN pg_roles u ON u.oid=m.member LEFT JOIN pg_roles g ON g.oid=m.grantor
  UNION ALL
  SELECT '05_schema_acl', jsonb_build_object('schema',n.nspname,
    'owner',pg_get_userbyid(n.nspowner),'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC'
      ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),
    'privilege',a.privilege_type,'grantable',a.is_grantable)
  FROM scope n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
  UNION ALL
  SELECT '06_relations_rls', jsonb_build_object('schema',nspname,'name',relname,
    'kind',relkind,'owner',pg_get_userbyid(relowner),'rls',relrowsecurity,
    'force_rls',relforcerowsecurity,'replica_identity',relreplident,
    'view_security_invoker',CASE WHEN relkind='v' THEN
      'security_invoker=true'=ANY(coalesce(reloptions,ARRAY[]::text[])) ELSE NULL END,
    'view_definition_sha256',CASE WHEN relkind IN ('v','m') THEN
      encode(sha256(convert_to(pg_get_viewdef(oid,true),'UTF8')),'hex') ELSE NULL END)
  FROM relations
  UNION ALL
  SELECT '07_policies', jsonb_build_object('schema',p.schemaname,'table',p.tablename,
    'policy',p.policyname,'permissive',p.permissive,'roles',p.roles,'command',p.cmd,
    'using',p.qual,'with_check',p.with_check)
  FROM pg_policies p JOIN scope n ON n.nspname=p.schemaname
  UNION ALL
  SELECT '08_relation_acl', jsonb_build_object('schema',c.nspname,'relation',c.relname,
    'kind',c.relkind,'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
    'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
  FROM relations c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,
    acldefault(CASE WHEN c.relkind='S' THEN 'S' ELSE 'r' END::"char",c.relowner))) a
  UNION ALL
  SELECT '09_column_acl', jsonb_build_object('schema',c.nspname,'relation',c.relname,
    'column',b.attname,'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
    'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
  FROM relations c JOIN pg_attribute b ON b.attrelid=c.oid AND b.attnum>0 AND NOT b.attisdropped
    CROSS JOIN LATERAL aclexplode(b.attacl) a
  UNION ALL
  SELECT '10_default_acl', jsonb_build_object('owner',pg_get_userbyid(d.defaclrole),
    'schema',n.nspname,'global',d.defaclnamespace=0,'object_type',d.defaclobjtype,
    'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
    'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  UNION ALL
  SELECT '11_functions', jsonb_build_object('schema',nspname,'name',proname,
    'identity_arguments',pg_get_function_identity_arguments(oid),
    'owner',pg_get_userbyid(proowner),'kind',prokind,'security_definer',prosecdef,
    'language',(SELECT lanname FROM pg_language WHERE oid=prolang),
    'volatility',provolatile,'leakproof',proleakproof,
    'security_settings',(SELECT coalesce(jsonb_agg(x ORDER BY x),'[]'::jsonb)
      FROM unnest(proconfig) x WHERE x LIKE 'search_path=%' OR x LIKE 'row_security=%'),
    'definition_sha256',encode(sha256(convert_to(
      replace(pg_get_functiondef(oid),E'\r\n',E'\n'),'UTF8')),'hex'))
  FROM functions
  UNION ALL
  SELECT '12_function_acl', jsonb_build_object('schema',p.nspname,'name',p.proname,
    'identity_arguments',pg_get_function_identity_arguments(p.oid),
    'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
    'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
  FROM functions p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  UNION ALL
  SELECT '13_effective_relation_privileges', jsonb_build_object('role',a.rolname,
    'schema',c.nspname,'relation',c.relname,'schema_usage',has_schema_privilege(a.oid,c.relnamespace,'USAGE'),
    'select',has_table_privilege(a.oid,c.oid,'SELECT'),
    'insert',has_table_privilege(a.oid,c.oid,'INSERT'),
    'update',has_table_privilege(a.oid,c.oid,'UPDATE'),
    'delete',has_table_privilege(a.oid,c.oid,'DELETE'),
    'truncate',has_table_privilege(a.oid,c.oid,'TRUNCATE'))
  FROM actors a CROSS JOIN relations c WHERE c.relkind<>'S'
  UNION ALL
  SELECT '14_effective_column_privileges', jsonb_build_object('role',a.rolname,
    'schema',c.nspname,'relation',c.relname,'column',b.attname,
    'select',has_column_privilege(a.oid,c.oid,b.attnum,'SELECT'),
    'insert',has_column_privilege(a.oid,c.oid,b.attnum,'INSERT'),
    'update',has_column_privilege(a.oid,c.oid,b.attnum,'UPDATE'))
  FROM actors a CROSS JOIN relations c JOIN pg_attribute b ON b.attrelid=c.oid
    AND b.attnum>0 AND NOT b.attisdropped WHERE c.relkind<>'S'
  UNION ALL
  SELECT '15_effective_function_privileges', jsonb_build_object('role',a.rolname,
    'schema',p.nspname,'name',p.proname,'identity_arguments',pg_get_function_identity_arguments(p.oid),
    'schema_usage',has_schema_privilege(a.oid,p.pronamespace,'USAGE'),
    'execute',has_function_privilege(a.oid,p.oid,'EXECUTE'))
  FROM actors a CROSS JOIN functions p
  UNION ALL
  SELECT '16_triggers', jsonb_build_object('schema',c.nspname,'table',c.relname,
    'trigger',t.tgname,'enabled',t.tgenabled,'type_mask',t.tgtype,
    'function_schema',n.nspname,'function',p.proname,
    'function_arguments',pg_get_function_identity_arguments(p.oid),
    'function_owner',pg_get_userbyid(p.proowner),'security_definer',p.prosecdef,
    'definition_sha256',encode(sha256(convert_to(pg_get_triggerdef(t.oid,true),'UTF8')),'hex'))
  FROM pg_trigger t JOIN relations c ON c.oid=t.tgrelid
    JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE NOT t.tgisinternal
  UNION ALL
  SELECT '17_publications', jsonb_build_object('name',pubname,'owner',pg_get_userbyid(pubowner),
    'all_tables',puballtables,'insert',pubinsert,'update',pubupdate,
    'delete',pubdelete,'truncate',pubtruncate,
    'via_partition_root',to_jsonb(p)->'pubviaroot') FROM pg_publication p
  UNION ALL
  SELECT '18_publication_tables', jsonb_build_object('publication',pubname,
    'schema',schemaname,'table',tablename,'columns',to_jsonb(p)->'attnames',
    'row_filter',to_jsonb(p)->'rowfilter') FROM pg_publication_tables p
  UNION ALL
  SELECT '19_sequence_privileges', jsonb_build_object('role',a.rolname,
    'schema',c.nspname,'sequence',c.relname,
    'usage',has_sequence_privilege(a.oid,c.oid,'USAGE'),
    'select',has_sequence_privilege(a.oid,c.oid,'SELECT'),
    'update',has_sequence_privilege(a.oid,c.oid,'UPDATE'))
  FROM actors a CROSS JOIN relations c WHERE c.relkind='S'
  UNION ALL
  SELECT '20_publication_schemas', jsonb_build_object('publication',p.pubname,
    'schema',n.nspname)
  FROM pg_publication_namespace x JOIN pg_publication p ON p.oid=x.pnpubid
    JOIN pg_namespace n ON n.oid=x.pnnspid
)
SELECT section, count(*) AS item_count, jsonb_agg(item ORDER BY item::text) AS details
FROM items GROUP BY section ORDER BY section;

ROLLBACK;

-- Interpretation (catalog inspection is not a real-JWT authorization test):
-- * profiles/users: anon reads denied; authenticated profile visibility is self
--   or shared active group; users not generally readable; self-only UPDATE intact.
-- * group/chat/notification RPCs: only intended backend roles can execute.
-- * private device/recovery RPCs: dedicated verifier roles only, no inheritance
--   from authenticator/anon/authenticated/service_role into verifier access.
-- * handle_new_user: postgres owner, SECURITY DEFINER, empty search_path; enabled
--   auth.users INSERT trigger. Username validation trigger enabled on profiles.
-- * realtime: room_message_events published with INSERT; messages/body-bearing
--   tables must not be accidentally included. Review all_tables/schema publishing.
-- * PUBLIC grants and column/default ACLs matter even when table grants look safe.
-- Empty/missing sections or Dashboard row truncation are NOT evidence of absence.
-- This does not audit Auth/SMTP/redirects, backups, or hosted Realtime switches.
