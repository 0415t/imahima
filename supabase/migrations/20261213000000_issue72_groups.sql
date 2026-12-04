-- Issue #72. Preserve legacy names and invitation codes; validate new writes only.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $guard$ BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'Expected postgres execution role'; END IF;
END $guard$;
GRANT UPDATE (room_name) ON public.rooms TO service_role;
create or replace function public.group_mvp_execute(p_operation text, p_actor uuid, p_args jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_room public.rooms%rowtype;
  v_id uuid;
  v_data jsonb;
  v_name text;
  v_code text;
  v_constraint text;
  v_inserted integer;
  v_limit integer := coalesce((p_args->>'limit')::integer, 50);
  v_offset integer := coalesce((p_args->>'offset')::integer, 0);
begin
  if p_actor is null or not exists (select 1 from public.profiles where id = p_actor) then
    return jsonb_build_object('status', 409, 'data', jsonb_build_object('error', 'Profile required'));
  end if;
  if v_limit not between 1 and 100 or v_offset not between 0 and 100000 then
    return jsonb_build_object('status', 400, 'data', jsonb_build_object('error', 'Invalid pagination'));
  end if;
  if p_operation = 'create' then
    v_name := btrim(p_args->>'name');
    if jsonb_typeof(p_args->'name') is distinct from 'string' or char_length(v_name) not between 1 and 30 then
      return jsonb_build_object('status', 400, 'data', jsonb_build_object('error', 'Invalid name'));
    end if;
    for attempt in 1..3 loop
      begin
        insert into public.rooms(room_name, room_key, mvp_created_by, mvp_managed)
        values (v_name, public.generate_room_key(), p_actor, true) returning * into v_room;
        exit;
      exception when unique_violation then
        get stacked diagnostics v_constraint = CONSTRAINT_NAME;
        if v_constraint <> 'rooms_room_key_unique' or attempt = 3 then raise; end if;
      end;
    end loop;
    insert into public.room_members(room_id, user_id, role) values (v_room.id, p_actor, 'member');
    return jsonb_build_object('status', 201, 'data', jsonb_build_object(
      'group', jsonb_build_object('id', v_room.id, 'name', v_room.room_name), 'invite_code', v_room.room_key));
  elsif p_operation = 'join' then
    v_code := p_args->>'invite_code';
    if v_code is null or v_code !~ '^[A-Za-z0-9]{6,64}$' then
      return jsonb_build_object('status', 400, 'data', jsonb_build_object('error', 'Invalid invitation code'));
    end if;
    select * into v_room from public.rooms where room_key = v_code and mvp_archived_at is null for update;
    if not found then
      return jsonb_build_object('status', 400, 'data', jsonb_build_object('error', 'Invalid invitation code'));
    end if;
    insert into public.room_members(room_id, user_id, role) values (v_room.id, p_actor, 'member')
      on conflict (room_id, user_id) do nothing;
    get diagnostics v_inserted = ROW_COUNT;
    return jsonb_build_object('status', case when v_inserted = 1 then 201 else 200 end,
      'data', jsonb_build_object('group', jsonb_build_object('id', v_room.id, 'name', v_room.room_name)));
  elsif p_operation = 'list' then
    with page as materialized (
      select r.id, r.room_name from public.room_members m join public.rooms r on r.id=m.room_id
      where m.user_id=p_actor and r.mvp_archived_at is null
      order by r.id limit v_limit+1 offset v_offset
    ), counts as (
      select m.room_id, count(*) as member_count,
        count(*) filter (where p.is_free is true and (p.free_until is null or p.free_until>now())) as free_count
      from public.room_members m join page on page.id=m.room_id
      left join public.profiles p on p.id=m.user_id group by m.room_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',page.id,'name',page.room_name,
      'member_count',coalesce(c.member_count,0),'free_count',coalesce(c.free_count,0)) order by page.id),'[]'::jsonb)
      into v_data from page left join counts c on c.room_id=page.id;
    return jsonb_build_object('status', 200, 'data', jsonb_build_object(
      'groups', (select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb) from jsonb_array_elements(v_data) with ordinality where ordinality <= v_limit),
      'next_offset', case when jsonb_array_length(v_data) > v_limit then v_offset + v_limit else null end));
  elsif p_operation in ('members', 'invite', 'leave', 'rename') then
    v_id := (p_args->>'room_id')::uuid;
    select * into v_room from public.rooms where id = v_id and mvp_archived_at is null for update;
    if not found or not exists (select 1 from public.room_members where room_id = v_id and user_id = p_actor) then
      return jsonb_build_object('status', 404, 'data', jsonb_build_object('error', 'Group not found'));
    end if;
    if p_operation = 'rename' then
      if v_room.mvp_created_by is distinct from p_actor then
        return jsonb_build_object('status', 403, 'data', jsonb_build_object('error', 'Creator access required'));
      end if;
      v_name := btrim(p_args->>'name');
      if jsonb_typeof(p_args->'name') is distinct from 'string' or char_length(v_name) not between 1 and 30 then
        return jsonb_build_object('status', 400, 'data', jsonb_build_object('error', 'Invalid name'));
      end if;
      update public.rooms set room_name=v_name where id=v_id;
      return jsonb_build_object('status', 200, 'data', jsonb_build_object('group',jsonb_build_object('id',v_id,'name',v_name)));
    elsif p_operation = 'invite' then
      return jsonb_build_object('status', 200, 'data', jsonb_build_object('invite_code', v_room.room_key));
    elsif p_operation = 'leave' then
      delete from public.room_members where room_id = v_id and user_id = p_actor;
      -- The membership statement trigger handles explicit leave and Auth CASCADE.
      return jsonb_build_object('status', 204, 'data', null);
    else
      -- Match the confirmed timer contract: NULL deadline is unlimited ON,
      -- <= now() is expired. Use transaction time, as auto_expire_free_status does.
      select coalesce(jsonb_agg(x.item order by x.user_id), '[]'::jsonb) into v_data from (
        select m.user_id, jsonb_build_object('id', p.id,
          'username', coalesce(nullif(btrim(p.username), ''), '名前未設定'),
          'is_free', coalesce(p.is_free, false) and (p.free_until is null or p.free_until > now()),
          'free_until', p.free_until) as item
        from public.room_members m join public.profiles p on p.id = m.user_id
        where m.room_id = v_id order by m.user_id limit v_limit + 1 offset v_offset
      ) x;
      return jsonb_build_object('status', 200, 'data', jsonb_build_object(
        'members', (select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb) from jsonb_array_elements(v_data) with ordinality where ordinality <= v_limit),
        'next_offset', case when jsonb_array_length(v_data) > v_limit then v_offset + v_limit else null end,
        'evaluated_at', now()));
    end if;
  end if;
  return jsonb_build_object('status', 400, 'data', jsonb_build_object('error', 'Unknown operation'));
end;
$$;

revoke all on function public.group_mvp_execute(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.group_mvp_execute(text,uuid,jsonb) to service_role;

COMMIT;
