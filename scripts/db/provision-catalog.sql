-- Internal fingerprint only. Never print these definitions or configuration.
WITH ns AS (
  SELECT oid,nspname,nspowner,nspacl FROM pg_catalog.pg_namespace
  WHERE nspname IN ('public','supabase_migrations','imahima_provisioning')
    OR nspname LIKE '%\_private' ESCAPE '\'
), rel AS (
  SELECT c.*,n.nspname FROM pg_catalog.pg_class c JOIN ns n ON n.oid=c.relnamespace
), items AS (
  SELECT 'schema' AS kind,jsonb_build_array(nspname,nspowner,nspacl) AS value FROM ns
  UNION ALL
  SELECT 'relation',jsonb_build_array(nspname,relname,relkind,relowner,relacl,
    relrowsecurity,relforcerowsecurity,relreplident,reloptions,
    CASE WHEN relkind IN ('v','m') THEN pg_catalog.pg_get_viewdef(oid,true) END) FROM rel
  UNION ALL
  SELECT 'column',jsonb_build_array(r.nspname,r.relname,a.attnum,a.attname,a.atttypid,
    a.atttypmod,a.attnotnull,a.attidentity,a.attgenerated,a.attisdropped,a.attacl,
    pg_catalog.pg_get_expr(d.adbin,d.adrelid))
  FROM rel r JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND a.attnum>0
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
  UNION ALL
  SELECT 'constraint',jsonb_build_array(r.nspname,r.relname,c.conname,c.contype,
    c.convalidated,pg_catalog.pg_get_constraintdef(c.oid,true))
  FROM rel r JOIN pg_catalog.pg_constraint c ON c.conrelid=r.oid
  UNION ALL
  SELECT 'index',jsonb_build_array(r.nspname,r.relname,i.indisvalid,i.indisready,
    pg_catalog.pg_get_indexdef(i.indexrelid)) FROM rel r
    JOIN pg_catalog.pg_index i ON i.indrelid=r.oid
  UNION ALL
  SELECT 'policy',jsonb_build_array(r.nspname,r.relname,p.polname,p.polcmd,p.polpermissive,
    p.polroles,pg_catalog.pg_get_expr(p.polqual,p.polrelid),pg_catalog.pg_get_expr(p.polwithcheck,p.polrelid))
  FROM rel r JOIN pg_catalog.pg_policy p ON p.polrelid=r.oid
  UNION ALL
  SELECT 'function',jsonb_build_array(n.nspname,p.proname,p.proowner,p.proacl,
    replace(pg_catalog.pg_get_functiondef(p.oid),E'\r\n',E'\n'))
  FROM pg_catalog.pg_proc p JOIN ns n ON n.oid=p.pronamespace WHERE p.prokind IN ('f','p')
  UNION ALL
  SELECT 'trigger',jsonb_build_array(n.nspname,c.relname,t.tgname,t.tgenabled,
    pg_catalog.pg_get_triggerdef(t.oid,true))
  FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE NOT t.tgisinternal AND (n.oid IN (SELECT oid FROM ns) OR n.nspname='auth')
  UNION ALL
  SELECT 'role',jsonb_build_array(rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,
    rolcanlogin,rolreplication,rolbypassrls) FROM pg_catalog.pg_roles
  UNION ALL
  SELECT 'membership',to_jsonb(m) FROM pg_catalog.pg_auth_members m
  UNION ALL
  SELECT 'default_acl',to_jsonb(d) FROM pg_catalog.pg_default_acl d
  UNION ALL
  SELECT 'publication',to_jsonb(p) FROM pg_catalog.pg_publication p
  UNION ALL
  SELECT 'publication_table',to_jsonb(p) FROM pg_catalog.pg_publication_tables p
  UNION ALL
  SELECT 'publication_schema',to_jsonb(p) FROM pg_catalog.pg_publication_namespace p
  UNION ALL
  SELECT 'extension',jsonb_build_array(extname,extowner,extnamespace,extversion)
  FROM pg_catalog.pg_extension
)
SELECT coalesce(jsonb_agg(jsonb_build_array(kind,value) ORDER BY kind,value::text),'[]'::jsonb)::text AS catalog
FROM items;
