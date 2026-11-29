-- Issue #54: fixed code point policy, no rewrite of legacy profile values.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $guard$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE oid='public.handle_new_user()'::regprocedure
      AND proowner='postgres'::regrole AND prosecdef AND proconfig=ARRAY['search_path=""']
  ) THEN RAISE EXCEPTION 'Expected postgres-owned hardened Auth trigger'; END IF;
END $guard$;
CREATE SCHEMA signup_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA signup_private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA signup_private TO authenticated, service_role;
CREATE FUNCTION signup_private.normalize_username(value text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  normalized text;
  n integer;
  points integer[] := ARRAY[]::integer[];
  i integer;
  previous integer;
  following integer;
  emoji_ranges CONSTANT int4multirange := '{[126976,129791],[8960,9215],[9728,10175],[11008,11263],[8596,8703],[9642,9727],[169,169],[174,174],[8252,8252],[8265,8265],[8482,8482],[8505,8505],[12336,12336],[12349,12349],[12951,12951],[12953,12953]}';
BEGIN
  IF value IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid-display-name'; END IF;
  FOR i IN 1..char_length(value) LOOP
    n := ascii(substr(value,i,1));
    IF n BETWEEN 0 AND 31
      OR n BETWEEN 127 AND 159
      OR n BETWEEN 173 AND 173
      OR n BETWEEN 847 AND 847
      OR n BETWEEN 1564 AND 1564
      OR n BETWEEN 4447 AND 4448
      OR n BETWEEN 6068 AND 6069
      OR n BETWEEN 6155 AND 6159
      OR n BETWEEN 8203 AND 8204
      OR n BETWEEN 8206 AND 8207
      OR n BETWEEN 8232 AND 8238
      OR n BETWEEN 8288 AND 8303
      OR n BETWEEN 12644 AND 12644
      OR n BETWEEN 55296 AND 57343
      OR n BETWEEN 65024 AND 65037
      OR n BETWEEN 65279 AND 65279
      OR n BETWEEN 65440 AND 65440
      OR n BETWEEN 65520 AND 65531
      OR n BETWEEN 113824 AND 113827
      OR n BETWEEN 119155 AND 119162
      OR n BETWEEN 917504 AND 921599
      OR n BETWEEN 1536 AND 1541
      OR n BETWEEN 1757 AND 1757
      OR n BETWEEN 1807 AND 1807
      OR n BETWEEN 2192 AND 2193
      OR n BETWEEN 2274 AND 2274
      OR n BETWEEN 69821 AND 69821
      OR n BETWEEN 69837 AND 69837
      OR n BETWEEN 78896 AND 78933 THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid-display-name';
    END IF;
  END LOOP;
  normalized := btrim(value, chr(32) || chr(160) || chr(5760) || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197) || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8239) || chr(8287) || chr(12288));
  IF char_length(normalized) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid-display-name';
  END IF;
  FOR i IN 1..char_length(normalized) LOOP points := array_append(points,ascii(substr(normalized,i,1))); END LOOP;
  FOR i IN 1..array_length(points,1) LOOP
    n := points[i]; previous := points[i-1]; following := points[i+1];
    IF n IN (65038,65039) AND NOT coalesce(previous <@ emoji_ranges, false)
      AND NOT coalesce(n=65039 AND following=8419 AND
        (previous IN (35,42) OR previous BETWEEN 48 AND 57), false) THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid-display-name';
    END IF;
    IF n=8205 THEN
      IF previous IN (65038,65039) THEN previous := points[i-2]; END IF;
      IF NOT coalesce(previous <@ emoji_ranges, false) OR NOT coalesce(following <@ emoji_ranges, false) THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid-display-name';
      END IF;
    END IF;
  END LOOP;
  RETURN normalized;
END $$;
REVOKE ALL ON FUNCTION signup_private.normalize_username(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION signup_private.normalize_username(text) TO authenticated, service_role;
CREATE FUNCTION signup_private.validate_profile_username() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.username IS NOT DISTINCT FROM OLD.username THEN RETURN NEW; END IF;
  END IF;
  NEW.username := signup_private.normalize_username(NEW.username);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION signup_private.validate_profile_username() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER validate_profile_username BEFORE INSERT OR UPDATE OF username ON public.profiles
FOR EACH ROW EXECUTE FUNCTION signup_private.validate_profile_username();
-- CREATE OR REPLACE preserves OID, owner, ACL; security/search_path remain explicit.
CREATE OR REPLACE FUNCTION public.handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE username text;
BEGIN
  IF jsonb_typeof(NEW.raw_user_meta_data->'username') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid-display-name';
  END IF;
  username := signup_private.normalize_username(NEW.raw_user_meta_data->>'username');
  INSERT INTO public.profiles(id,username,is_free) VALUES(NEW.id,username,false);
  RETURN NEW;
END $$;
COMMIT;
