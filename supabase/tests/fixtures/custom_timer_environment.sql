-- Isolated CI database only. Capture existing RPC security metadata before replacement.
grant update (is_free, free_until) on public.profiles to service_role;
grant select (id, user_id, status, free_until) on public.free_end_notification_claims to service_role;
create table public.timer_rpc_metadata as
select oid, proowner, proacl, prosecdef, proconfig
from pg_proc where oid in (
  'public.set_profile_is_free(uuid,boolean,integer)'::regprocedure,
  'public.extend_profile_is_free(uuid)'::regprocedure,
  'public.extend_profile_is_free_from_notification(uuid,uuid)'::regprocedure
);
