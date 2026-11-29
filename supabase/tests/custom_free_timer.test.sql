-- Isolated CI database only. All data/DDL (including controlled clocks) roll back.
begin;
insert into auth.users(id) values ('a9100000-0000-4000-8000-000000000001');
insert into public.profiles(id, username) values ('a9100000-0000-4000-8000-000000000001', 'custom timer');

-- 1. Security metadata, signatures and ACLs survive CREATE OR REPLACE.
do $$
begin
  assert (select count(*) = 3 from public.timer_rpc_metadata);
  assert not exists (
    select 1 from public.timer_rpc_metadata before
    left join pg_proc after on after.oid = before.oid
    where after.oid is null or
      row(before.proowner,before.proacl,before.prosecdef,before.proconfig)
      is distinct from row(after.proowner,after.proacl,after.prosecdef,after.proconfig)
  ), 'RPC security metadata changed';
  assert not has_function_privilege('authenticated', 'public.set_profile_is_free(uuid,boolean,integer)', 'execute');
  assert has_function_privilege('service_role', 'public.set_profile_is_free(uuid,boolean,integer)', 'execute');
end $$;

-- 2. Real clock and real role: minute range, unlimited, re-ON, OFF and validation.
set local role service_role;
do $$
declare
  actor uuid := 'a9100000-0000-4000-8000-000000000001';
  minutes integer; result record; started timestamptz; deadline timestamptz;
begin
  foreach minutes in array array[1,45,60,120,1440] loop
    perform public.set_profile_is_free(actor,false,null);
    started := clock_timestamp();
    select * into result from public.set_profile_is_free(actor,true,minutes);
    assert result.is_free and result.free_until between
      started + make_interval(mins => minutes) and clock_timestamp() + make_interval(mins => minutes);
    deadline := result.free_until;
    select * into result from public.set_profile_is_free(actor,true,2);
    assert result.free_until = deadline, 're-ON overwrote deadline';
  end loop;
  foreach minutes in array array[0,-1,1441] loop
    begin
      perform public.set_profile_is_free(actor,true,minutes);
      raise exception 'invalid re-ON accepted';
    exception when raise_exception then
      if sqlerrm <> 'duration_minutes must be an integer between 1 and 1440, or null' then raise; end if;
    end;
    assert (select free_until = deadline from public.profiles where id=actor);
  end loop;
  perform public.set_profile_is_free(actor,false,null);
  select * into result from public.set_profile_is_free(actor,true);
  assert result.is_free and result.free_until is null;
  select * into result from public.set_profile_is_free(actor,true,1);
  assert result.is_free and result.free_until is null, 'unlimited re-ON changed';
  perform public.set_profile_is_free(actor,false,null);
  assert (select not is_free and free_until is null from public.profiles where id=actor);
  begin
    perform public.set_profile_is_free(actor,false,1441);
    raise exception 'invalid OFF duration accepted';
  exception when raise_exception then
    if sqlerrm <> 'duration_minutes must be an integer between 1 and 1440, or null' then raise; end if;
  end;
  update public.profiles set is_free=true,free_until=clock_timestamp()-interval '1 second' where id=actor;
  started := clock_timestamp();
  select * into result from public.set_profile_is_free(actor,true,1);
  assert result.is_free and result.free_until between started+interval '1 minute' and clock_timestamp()+interval '1 minute',
    'expired re-ON failed';
end $$;
reset role;

-- 3. Short timers are eligible once; unlimited/expired timers remain ineligible.
do $$
declare actor uuid := 'a9100000-0000-4000-8000-000000000001'; minutes integer; n integer;
begin
  for minutes in 1..5 loop
    delete from public.free_end_notification_claims where user_id=actor;
    update public.profiles set is_free=true,free_until=now()+make_interval(mins=>minutes) where id=actor;
    select count(*) into n from public.claim_free_end_notifications();
    assert n=1, 'short timer not claimed';
    select count(*) into n from public.claim_free_end_notifications();
    assert n=0, 'duplicate short timer claim';
  end loop;
  update public.profiles set free_until=null where id=actor;
  assert (select count(*)=0 from public.claim_free_end_notifications());
  update public.profiles set free_until=now() where id=actor;
  assert (select count(*)=0 from public.claim_free_end_notifications());
  perform public.auto_expire_free_status();
  assert (select not is_free and free_until is null from public.profiles where id=actor);
end $$;

-- 4. Freeze only the RPC clock expressions inside this rollback-only transaction.
-- Exact equality / one microsecond over cannot be exercised reliably with wall time.
-- Functions otherwise execute their installed bodies, ACLs, locks and updates.
do $$
declare signature regprocedure;
begin
  foreach signature in array array[
    'public.extend_profile_is_free(uuid)'::regprocedure,
    'public.extend_profile_is_free_from_notification(uuid,uuid)'::regprocedure
  ] loop
    execute replace(pg_get_functiondef(signature), 'clock_timestamp()',
      '''2030-01-01 00:00:00+00''::timestamptz');
  end loop;
end $$;

-- 5. Both routes: exact 24h permitted, 24h+1us rejected with no side effects.
do $$
declare
  actor uuid := 'a9100000-0000-4000-8000-000000000001';
  base timestamptz := '2030-01-01 00:00:00+00';
  notification boolean; delta interval; claim uuid; result record;
  before_profile jsonb; before_claims jsonb; before_events jsonb; before_outbox jsonb;
begin
  foreach notification in array array[false,true] loop
    foreach delta in array array[interval '0',interval '1 microsecond'] loop
      delete from public.free_end_notification_claims where user_id=actor;
      update public.profiles set is_free=true,free_until=base+interval '23 hours 30 minutes'+delta where id=actor;
      insert into public.free_end_notification_claims(user_id,free_until,status,sent_at)
        select actor,free_until,'sent',base from public.profiles where id=actor returning id into claim;
      select to_jsonb(p) into before_profile from public.profiles p where id=actor;
      select jsonb_agg(to_jsonb(c) order by id) into before_claims from public.free_end_notification_claims c;
      select jsonb_agg(to_jsonb(e) order by id) into before_events from public.member_free_events e;
      select jsonb_agg(to_jsonb(n) order by id) into before_outbox from public.member_free_notifications n;
      if delta = interval '0' then
        if notification then
          select * into result from public.extend_profile_is_free_from_notification(actor,claim);
        else
          select * into result from public.extend_profile_is_free(actor);
        end if;
        assert result.free_until=base+interval '24 hours', 'exact 24h rejected or miscalculated';
      else
        begin
          if notification then perform public.extend_profile_is_free_from_notification(actor,claim);
          else perform public.extend_profile_is_free(actor); end if;
          raise exception 'over-limit extension accepted';
        exception when raise_exception then
          if sqlerrm <> 'Cannot extend: remaining time would exceed 24 hours' then raise; end if;
        end;
        assert (select to_jsonb(p)=before_profile from public.profiles p where id=actor), 'rejection mutated profile';
      end if;
      assert (select jsonb_agg(to_jsonb(c) order by id) from public.free_end_notification_claims c) is not distinct from before_claims;
      assert (select jsonb_agg(to_jsonb(e) order by id) from public.member_free_events e) is not distinct from before_events;
      assert (select jsonb_agg(to_jsonb(n) order by id) from public.member_free_notifications n) is not distinct from before_outbox;
    end loop;
  end loop;
end $$;

-- 6. Preserve normal 30m, notification replay prevention and invalid state guards.
do $$
declare actor uuid := 'a9100000-0000-4000-8000-000000000001';
  base timestamptz := '2030-01-01 00:00:00+00'; claim uuid; result record; notification boolean; state integer;
begin
  delete from public.free_end_notification_claims where user_id=actor;
  update public.profiles set is_free=true,free_until=base+interval '1 minute' where id=actor;
  insert into public.free_end_notification_claims(user_id,free_until,status)
    values(actor,base+interval '1 minute','sent') returning id into claim;
  select * into result from public.extend_profile_is_free_from_notification(actor,claim);
  assert result.free_until=base+interval '31 minutes';
  begin
    perform public.extend_profile_is_free_from_notification(actor,claim);
    raise exception 'notification replay accepted';
  exception when raise_exception then
    if sqlerrm <> 'Cannot extend: free_until has changed since notification' then raise; end if;
  end;
  select * into result from public.extend_profile_is_free(actor);
  assert result.free_until=base+interval '61 minutes';
  foreach notification in array array[false,true] loop
    for state in 1..3 loop
      update public.profiles set is_free=(state<>1),free_until=case when state=2 then null else base end where id=actor;
      begin
        if notification then perform public.extend_profile_is_free_from_notification(actor,claim);
        else perform public.extend_profile_is_free(actor); end if;
        raise exception 'invalid state accepted';
      exception when raise_exception then
        if sqlerrm <> 'Cannot extend: not in an active timed free state' then raise; end if;
      end;
    end loop;
  end loop;
end $$;

-- 7. Claim guards (including transient processing) never modify related state.
do $$
declare actor uuid := 'a9100000-0000-4000-8000-000000000001';
  base timestamptz := '2030-01-01 00:00:00+00'; claim uuid;
  state text; expected text; before_profile jsonb; before_claim jsonb;
begin
  foreach state in array array['processing','pending','sent','missing'] loop
    delete from public.free_end_notification_claims where user_id=actor;
    update public.profiles set is_free=true,free_until=base+interval '1 minute' where id=actor;
    insert into public.free_end_notification_claims(user_id,free_until,status)
      values(actor,base+interval '1 minute',case when state='missing' then 'sent' else state end)
      returning id into claim;
    expected := case state
      when 'processing' then 'Cannot extend: notification claim is processing'
      when 'pending' then 'Cannot extend: notification claim is not sent'
      when 'sent' then 'Cannot extend: free_until has changed since notification'
      else 'Cannot extend: notification claim not found' end;
    if state='sent' then
      update public.free_end_notification_claims set free_until=base+interval '2 minutes' where id=claim;
    end if;
    select to_jsonb(p) into before_profile from public.profiles p where id=actor;
    select to_jsonb(c) into before_claim from public.free_end_notification_claims c where id=claim;
    begin
      perform public.extend_profile_is_free_from_notification(actor,
        case when state='missing' then gen_random_uuid() else claim end);
      raise exception 'invalid claim accepted';
    exception when raise_exception then
      if sqlerrm <> expected then raise; end if;
    end;
    assert (select to_jsonb(p)=before_profile from public.profiles p where id=actor);
    assert (select to_jsonb(c)=before_claim from public.free_end_notification_claims c where id=claim);
  end loop;
end $$;
rollback;
