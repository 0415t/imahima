-- Migration 41. Additive privacy boundary; never replay or edit migrations 1-40.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $guard$
DECLARE target text; columns_sql text; signature text;
BEGIN
  IF current_user <> 'postgres' THEN RAISE EXCEPTION 'Reviewed postgres execution role required'; END IF;
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')) <> 3
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role' AND rolbypassrls)
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') AND rolsuper)
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon','authenticated') AND rolbypassrls)
    OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
      WHERE r.rolname IN ('anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Unexpected application role configuration';
  END IF;
  FOREACH target IN ARRAY ARRAY['profiles','users','rooms','room_members'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass(format('public.%I',target))
      AND relkind='r' AND relowner=current_user::regrole AND relrowsecurity AND NOT relforcerowsecurity) THEN
      RAISE EXCEPTION 'Unexpected table owner or RLS: %',target;
    END IF;
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['chat_private.message_json(public.messages)',
    'public.chat_send_message(uuid,uuid,text,uuid)','public.chat_delete_message(uuid,uuid,uuid)',
    'public.chat_list_messages(uuid,uuid,integer,jsonb)','public.chat_list_message_events(uuid,uuid,text,integer,jsonb)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure(signature)
      AND proowner=current_user::regrole AND NOT prosecdef AND prokind='f') THEN
      RAISE EXCEPTION 'Unexpected chat function owner or security: %',signature;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename IN ('profiles','users')
    AND NOT ((tablename='profiles' AND policyname IN ('Public profiles are viewable by everyone.',
      'Users can update own profile.','Client profile updates require ownership'))
      OR (tablename='users' AND policyname='Allow public read users'))) THEN
    RAISE EXCEPTION 'Review unexpected profile/users policies before applying';
  END IF;
  FOREACH target IN ARRAY ARRAY['profiles','users'] LOOP
    SELECT string_agg(quote_ident(attname),', ' ORDER BY attnum) INTO columns_sql
      FROM pg_attribute WHERE attrelid=to_regclass(format('public.%I',target)) AND attnum>0 AND NOT attisdropped;
    EXECUTE format('REVOKE SELECT ON public.%I FROM PUBLIC, anon',target);
    EXECUTE format('REVOKE SELECT (%s) ON public.%I FROM PUBLIC, anon',columns_sql,target);
    IF target='users' THEN
      EXECUTE 'REVOKE SELECT ON public.users FROM authenticated';
      EXECUTE format('REVOKE SELECT (%s) ON public.users FROM authenticated',columns_sql);
    END IF;
  END LOOP;
END $guard$;

-- New non-API namespace. A collision aborts rather than trusting existing code.
CREATE SCHEMA profile_private;
REVOKE ALL ON SCHEMA profile_private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA profile_private TO authenticated, service_role;

-- Only trusted server RPCs may supply the viewer. No profiles query, so no RLS recursion.
CREATE FUNCTION profile_private.visible_to(p_viewer uuid,p_target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' SET row_security=off AS $$
  SELECT p_viewer IS NOT NULL AND p_target IS NOT NULL AND
    (p_viewer=p_target OR EXISTS (
      SELECT 1 FROM public.room_members a
      JOIN public.room_members b ON b.room_id=a.room_id
      JOIN public.rooms r ON r.id=a.room_id
      WHERE a.user_id=p_viewer AND b.user_id=p_target AND r.mvp_archived_at IS NULL
    ));
$$;
REVOKE ALL ON FUNCTION profile_private.visible_to(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION profile_private.visible_to(uuid,uuid) TO service_role;

CREATE FUNCTION profile_private.can_read(p_target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' SET row_security=off AS $$
  SELECT profile_private.visible_to(auth.uid(),p_target);
$$;
REVOKE ALL ON FUNCTION profile_private.can_read(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION profile_private.can_read(uuid) TO authenticated;

DROP POLICY "Public profiles are viewable by everyone." ON public.profiles;
CREATE POLICY profiles_visible_select ON public.profiles FOR SELECT TO authenticated
  USING (profile_private.can_read(id));
CREATE POLICY profiles_select_requires_visibility ON public.profiles AS RESTRICTIVE FOR SELECT TO authenticated
  USING (profile_private.can_read(id));
DROP POLICY "Allow public read users" ON public.users;
-- Preserve existing self-only UPDATE policies, editable columns and backend ACLs.

-- Chat RPC replacements below pass the verified actor explicitly. Message rows,
-- bodies, ordering, events and the public RPC signatures are unchanged.

create function chat_private.message_json(p_message public.messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',p_message.id,'room_id',p_message.room_id,'room_seq',p_message.room_seq::text,
    'last_event_seq',p_message.last_event_seq::text,
    'sender',case when p.id is null then null else jsonb_build_object('id',p.id,
      'username',coalesce(nullif(btrim(p.username),''),'名前未設定')) end,
    'body',case when p_message.deleted_at is null then p_message.body else null end,
    'created_at',p_message.created_at,'deleted_at',p_message.deleted_at)
  from (select 1) x left join public.profiles p on p.id=p_message.sender_id
    and profile_private.visible_to(p_actor,p.id);
$$;

REVOKE ALL ON FUNCTION chat_private.message_json(public.messages,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION chat_private.message_json(public.messages,uuid) TO service_role;

create or replace function public.chat_send_message(p_actor uuid,p_room_id uuid,p_body text,p_client_message_id uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' set lock_timeout='5s' as $$
declare e jsonb; m public.messages%rowtype; t timestamptz; oldest timestamptz;
  n integer; seq bigint; event_no bigint; retry integer; normalized text;
begin
  e:=chat_private.actor_error(p_actor); if e is not null then return e; end if;
  normalized:=replace(p_body,E'\r\n',E'\n');
  if p_room_id is null or p_client_message_id is null or normalized is null
    or not chat_private.valid_body(normalized) then
    return chat_private.error(400,'INVALID_INPUT','Body must contain 1 to 500 code points and non-whitespace content');
  end if;
  -- Global per-user serialization FIRST, then exactly one room lock.
  perform pg_advisory_xact_lock(1128813617,hashtext(p_actor::text));
  perform 1 from public.rooms where id=p_room_id and mvp_archived_at is null for update;
  if not found or not exists(select 1 from public.room_members where room_id=p_room_id and user_id=p_actor) then
    return chat_private.error(404,'GROUP_NOT_FOUND','Group not found');
  end if;
  select * into m from public.messages where sender_id=p_actor and client_message_id=p_client_message_id;
  if found then
    if m.room_id<>p_room_id or (m.deleted_at is null and m.body is distinct from normalized) then
      return chat_private.error(409,'CLIENT_MESSAGE_ID_CONFLICT','Client message ID conflict');
    end if;
    return jsonb_build_object('status',200,'data',jsonb_build_object('message',chat_private.message_json(m,p_actor),'deduplicated',true));
  end if;
  t:=clock_timestamp();
  -- No deleted_at predicate: tombstones still consume their original send slot.
  select count(*),min(created_at) into n,oldest from public.messages
    where sender_id=p_actor and created_at>t-interval '60 seconds';
  if n>=10 then
    retry:=greatest(1,ceil(extract(epoch from oldest+interval '60 seconds'-t))::integer);
    return jsonb_build_object('status',429,'data',jsonb_build_object('error','Message rate limit exceeded',
      'code','MESSAGE_RATE_LIMITED','retry_after_seconds',retry));
  end if;
  select coalesce(max(room_seq),0)+1 into seq from public.messages where room_id=p_room_id;
  select coalesce(max(event_seq),0)+1 into event_no from public.room_message_events where room_id=p_room_id;
  insert into public.messages(room_id,sender_id,room_seq,body,client_message_id,created_at,last_event_seq)
    values(p_room_id,p_actor,seq,normalized,p_client_message_id,t,event_no) returning * into m;
  insert into public.room_message_events(room_id,event_seq,message_id,event_type,created_at)
    values(p_room_id,event_no,m.id,'created',t);
  return jsonb_build_object('status',201,'data',jsonb_build_object('message',chat_private.message_json(m,p_actor),'deduplicated',false));
end $$;

create or replace function public.chat_delete_message(p_actor uuid,p_room_id uuid,p_message_id uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' set lock_timeout='5s' as $$
declare e jsonb; m public.messages%rowtype; event_no bigint; t timestamptz;
begin
  e:=chat_private.actor_error(p_actor); if e is not null then return e; end if;
  if p_room_id is null or p_message_id is null then return chat_private.error(400,'INVALID_INPUT','IDs required'); end if;
  perform 1 from public.rooms where id=p_room_id and mvp_archived_at is null for update;
  if not found or not exists(select 1 from public.room_members where room_id=p_room_id and user_id=p_actor) then
    return chat_private.error(404,'GROUP_NOT_FOUND','Group not found');
  end if;
  select * into m from public.messages where id=p_message_id and room_id=p_room_id;
  if not found then return chat_private.error(404,'MESSAGE_NOT_FOUND','Message not found'); end if;
  if m.sender_id is distinct from p_actor then return chat_private.error(403,'MESSAGE_NOT_OWNED','Only the sender can delete this message'); end if;
  if m.deleted_at is not null then
    return jsonb_build_object('status',200,'data',jsonb_build_object('message',chat_private.message_json(m,p_actor),'already_deleted',true));
  end if;
  select coalesce(max(event_seq),0)+1 into event_no from public.room_message_events where room_id=p_room_id;
  t:=clock_timestamp();
  update public.messages set body=null,deleted_at=t,last_event_seq=event_no where id=m.id returning * into m;
  insert into public.room_message_events(room_id,event_seq,message_id,event_type,created_at)
    values(p_room_id,event_no,m.id,'deleted',t);
  return jsonb_build_object('status',200,'data',jsonb_build_object('message',chat_private.message_json(m,p_actor),'already_deleted',false));
end $$;

create or replace function public.chat_list_messages(p_actor uuid,p_room_id uuid,p_limit integer default 50,p_cursor jsonb default null)
returns jsonb language plpgsql volatile security invoker set search_path='' set lock_timeout='5s' as $$
declare e jsonb; rows jsonb; items jsonb; before_no bigint; maximum bigint; highwater bigint;
  more boolean; next_page jsonb;
begin
  e:=chat_private.actor_error(p_actor); if e is not null then return e; end if;
  if p_room_id is null or p_limit is null or p_limit not between 1 and 100 then
    return chat_private.error(400,'INVALID_INPUT','Invalid room or limit'); end if;
  perform 1 from public.rooms where id=p_room_id and mvp_archived_at is null for share;
  if not found or not exists(select 1 from public.room_members where room_id=p_room_id and user_id=p_actor) then
    return chat_private.error(404,'GROUP_NOT_FOUND','Group not found'); end if;
  select coalesce(max(room_seq),0) into maximum from public.messages where room_id=p_room_id;
  select coalesce(max(event_seq),0) into highwater from public.room_message_events where room_id=p_room_id;
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' then
      return chat_private.error(400,'INVALID_CURSOR','Invalid history cursor'); end if;
    if p_cursor->'v' is distinct from '1'::jsonb
      or p_cursor->>'room_id' is distinct from p_room_id::text
      or p_cursor->>'direction' is distinct from 'before'
      or jsonb_typeof(p_cursor->'before_seq') is distinct from 'string'
      or (p_cursor - array['v','room_id','direction','before_seq'])<>'{}'::jsonb then
      return chat_private.error(400,'INVALID_CURSOR','Invalid history cursor'); end if;
    before_no:=chat_private.sequence_value(p_cursor->>'before_seq');
    if before_no is null or before_no<1 or before_no>maximum then
      return chat_private.error(400,'INVALID_CURSOR','Invalid history position'); end if;
  end if;
  select coalesce(jsonb_agg(x.item order by x.seq desc),'[]'::jsonb) into rows from (
    select m.room_seq as seq,chat_private.message_json(m,p_actor) as item from public.messages m
    where m.room_id=p_room_id and (before_no is null or m.room_seq<before_no)
    order by m.room_seq desc limit p_limit+1
  ) x;
  more:=jsonb_array_length(rows)>p_limit;
  select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into items
    from jsonb_array_elements(rows) with ordinality where ordinality<=p_limit;
  if more then next_page:=jsonb_build_object('v',1,'room_id',p_room_id,'direction','before',
    'before_seq',items->(p_limit-1)->>'room_seq'); end if;
  return jsonb_build_object('status',200,'data',jsonb_build_object('messages',items,'next_cursor',next_page,
    'has_more',more,'sync_event_seq',highwater::text,'evaluated_at',clock_timestamp()));
end $$;

create or replace function public.chat_list_message_events(p_actor uuid,p_room_id uuid,p_after_event_seq text default '0',
  p_limit integer default 50,p_cursor jsonb default null)
returns jsonb language plpgsql volatile security invoker set search_path='' set lock_timeout='5s' as $$
declare e jsonb; after_no bigint; highwater bigint; maximum bigint; rows jsonb; items jsonb;
  states jsonb; more boolean; next_no bigint; next_page jsonb;
begin
  e:=chat_private.actor_error(p_actor); if e is not null then return e; end if;
  if p_room_id is null or p_limit is null or p_limit not between 1 and 100 then
    return chat_private.error(400,'INVALID_INPUT','Invalid room or limit'); end if;
  perform 1 from public.rooms where id=p_room_id and mvp_archived_at is null for share;
  if not found or not exists(select 1 from public.room_members where room_id=p_room_id and user_id=p_actor) then
    return chat_private.error(404,'GROUP_NOT_FOUND','Group not found'); end if;
  select coalesce(max(event_seq),0) into maximum from public.room_message_events where room_id=p_room_id;
  if p_cursor is null then
    after_no:=chat_private.sequence_value(p_after_event_seq); highwater:=maximum;
  else
    if jsonb_typeof(p_cursor)<>'object' then
      return chat_private.error(400,'INVALID_CURSOR','Invalid event cursor'); end if;
    if p_after_event_seq is distinct from '0'
      or p_cursor->'v' is distinct from '1'::jsonb
      or p_cursor->>'room_id' is distinct from p_room_id::text
      or p_cursor->>'direction' is distinct from 'after'
      or jsonb_typeof(p_cursor->'after_seq') is distinct from 'string'
      or jsonb_typeof(p_cursor->'through_seq') is distinct from 'string'
      or (p_cursor - array['v','room_id','direction','after_seq','through_seq'])<>'{}'::jsonb then
      return chat_private.error(400,'INVALID_CURSOR','Invalid event cursor'); end if;
    after_no:=chat_private.sequence_value(p_cursor->>'after_seq');
    highwater:=chat_private.sequence_value(p_cursor->>'through_seq');
  end if;
  if after_no is null or highwater is null or after_no>highwater or highwater>maximum then
    return chat_private.error(400,'INVALID_CURSOR','Invalid event position'); end if;
  select coalesce(jsonb_agg(x.item order by x.seq),'[]'::jsonb) into rows from (
    select event_seq as seq,jsonb_build_object('event_seq',event_seq::text,'type',event_type,
      'message_id',message_id,'created_at',created_at) as item
    from public.room_message_events where room_id=p_room_id and event_seq>after_no and event_seq<=highwater
    order by event_seq limit p_limit+1
  ) x;
  more:=jsonb_array_length(rows)>p_limit;
  select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into items
    from jsonb_array_elements(rows) with ordinality where ordinality<=p_limit;
  next_no:=case when more then (items->(p_limit-1)->>'event_seq')::bigint else highwater end;
  if more then next_page:=jsonb_build_object('v',1,'room_id',p_room_id,'direction','after',
    'after_seq',next_no::text,'through_seq',highwater::text); end if;
  select coalesce(jsonb_agg(chat_private.message_json(m,p_actor) order by m.room_seq),'[]'::jsonb) into states
    from public.messages m where m.room_id=p_room_id and m.id in (
      select (value->>'message_id')::uuid from jsonb_array_elements(items));
  return jsonb_build_object('status',200,'data',jsonb_build_object('events',items,'messages',states,
    'has_more',more,'next_cursor',next_page,'through_event_seq',highwater::text,'next_after_event_seq',next_no::text));
end $$;

-- No legacy formatter may return unfiltered sender profiles.
DROP FUNCTION chat_private.message_json(public.messages);
COMMIT;
