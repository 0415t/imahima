-- Full ledger only; executed by the existing isolated signup CI in both rebuild/upgrade.
-- Every fixture and injected policy/ACL is rolled back. Never use a shared DB.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
INSERT INTO auth.users(id,raw_user_meta_data) VALUES
 ('a4111111-1111-4111-8111-111111111111','{"username":"Viewer"}'),
 ('a4222222-2222-4222-8222-222222222222','{"username":"Sender"}'),
 ('a4333333-3333-4333-8333-333333333333','{"username":"Outsider"}');
INSERT INTO public.users(id,username) VALUES ('a4111111-1111-4111-8111-111111111111','Legacy row');

-- An extra permissive policy must not widen reads or updates.
CREATE POLICY profile_read_test_select ON public.profiles FOR SELECT TO authenticated USING (true);
CREATE POLICY profile_read_test_update ON public.profiles FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

CREATE FUNCTION pg_temp.visible(viewer uuid,target uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE found boolean;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',viewer::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',viewer,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id=target) INTO found;
  RESET ROLE;
  RETURN found;
EXCEPTION WHEN OTHERS THEN RESET ROLE; RAISE;
END $$;

DO $$
DECLARE a uuid:='a4111111-1111-4111-8111-111111111111';
 b uuid:='a4222222-2222-4222-8222-222222222222';
 c uuid:='a4333333-3333-4333-8333-333333333333';
 r1 uuid; r2 uuid; result jsonb; invite text; message uuid; n integer; role_name text; column_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_any_column_privilege(role_name,'public.users','SELECT');
    ASSERT NOT has_function_privilege(role_name,'profile_private.visible_to(uuid,uuid)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.group_mvp_execute(text,uuid,jsonb)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.chat_list_messages(uuid,uuid,integer,jsonb)','EXECUTE');
  END LOOP;
  ASSERT NOT has_any_column_privilege('anon','public.profiles','SELECT');
  ASSERT to_regprocedure('chat_private.message_json(public.messages)') IS NULL;
  ASSERT NOT has_function_privilege('authenticated','chat_private.message_json(public.messages,uuid)','EXECUTE');
  SET LOCAL ROLE anon;
  BEGIN PERFORM id FROM public.profiles; RAISE EXCEPTION 'anon profile read accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM username FROM public.users; RAISE EXCEPTION 'anon legacy read accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;
  ASSERT pg_temp.visible(a,a), 'Self must remain readable with no groups';
  ASSERT NOT pg_temp.visible(a,b), 'Unrelated user was visible';
  SET LOCAL ROLE authenticated;
  BEGIN PERFORM username FROM public.users; RAISE EXCEPTION 'authenticated legacy read accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM profile_private.visible_to(b,b); RAISE EXCEPTION 'Viewer spoof accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE public.profiles SET username='Edited',coment='Own comment',avatar_url='own-avatar' WHERE id=a;
  GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=1;
  FOREACH column_name IN ARRAY ARRAY['is_free','free_until','id','created_at','free_period_id'] LOOP
    ASSERT NOT has_column_privilege('authenticated','public.profiles',column_name,'UPDATE');
  END LOOP;
  RESET ROLE;
  ASSERT (SELECT username='Edited' AND coment='Own comment' AND avatar_url='own-avatar' FROM public.profiles WHERE id=a);

  SET LOCAL ROLE service_role;
  result:=public.group_mvp_execute('create',a,'{"name":"Privacy one"}');
  ASSERT result->>'status'='201';
  r1:=(result#>>'{data,group,id}')::uuid; invite:=result#>>'{data,invite_code}';
  ASSERT public.group_mvp_execute('join',b,jsonb_build_object('invite_code',invite))->>'status'='201';
  PERFORM public.set_profile_is_free(b,true,60);
  result:=public.chat_send_message(b,r1,'History must survive',gen_random_uuid());
  ASSERT result->>'status'='201' AND result#>>'{data,message,sender,id}'=b::text;
  message:=(result#>>'{data,message,id}')::uuid;
  RESET ROLE;
  ASSERT pg_temp.visible(a,b) AND pg_temp.visible(b,a);
  ASSERT NOT pg_temp.visible(a,c) AND NOT pg_temp.visible(c,b);
  -- All profile fields, including availability/deadline, use the same row boundary.
  SET LOCAL ROLE authenticated;
  ASSERT NOT EXISTS(SELECT id,username,is_free,free_until,coment,avatar_url FROM public.profiles WHERE id=b);
  RESET ROLE;
  PERFORM pg_temp.visible(a,b);
  SET LOCAL ROLE authenticated;
  ASSERT (SELECT is_free AND free_until IS NOT NULL FROM public.profiles WHERE id=b);
  UPDATE public.profiles SET username='Forbidden' WHERE id=b;
  GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0, 'Peer edit accepted';
  RESET ROLE;
  ASSERT (SELECT username='Sender' FROM public.profiles WHERE id=b);

  SET LOCAL ROLE service_role;
  result:=public.group_mvp_execute('create',a,'{"name":"Privacy two"}');
  r2:=(result#>>'{data,group,id}')::uuid;
  ASSERT public.group_mvp_execute('join',b,jsonb_build_object('invite_code',result#>>'{data,invite_code}'))->>'status'='201';
  ASSERT public.group_mvp_execute('leave',b,jsonb_build_object('room_id',r1))->>'status'='204';
  RESET ROLE;
  ASSERT pg_temp.visible(a,b), 'Second common group must preserve access';
  SET LOCAL ROLE service_role;
  result:=public.chat_list_messages(a,r1,50,null);
  ASSERT result#>>'{data,messages,0,sender,id}'=b::text;
  ASSERT public.group_mvp_execute('leave',b,jsonb_build_object('room_id',r2))->>'status'='204';
  RESET ROLE;
  ASSERT NOT pg_temp.visible(a,b) AND NOT pg_temp.visible(b,a), 'Last shared group left but access remains';
  ASSERT pg_temp.visible(b,b), 'Departed user lost own profile';
  SET LOCAL ROLE service_role;
  result:=public.chat_list_messages(a,r1,50,null);
  ASSERT result->>'status'='200';
  ASSERT result#>'{data,messages,0,sender}'='null'::jsonb;
  ASSERT result#>>'{data,messages,0,body}'='History must survive';
  result:=public.chat_list_message_events(a,r1,'0',50,null);
  ASSERT result#>'{data,messages,0,sender}'='null'::jsonb;
  ASSERT result#>>'{data,messages,0,body}'='History must survive';
  ASSERT public.chat_list_messages(b,r1,50,null)->>'status'='404';
  ASSERT public.group_mvp_execute('members',b,jsonb_build_object('room_id',r1))->>'status'='404';
  RESET ROLE;
  ASSERT (SELECT body='History must survive' AND sender_id=b AND deleted_at IS NULL FROM public.messages WHERE id=message);
  ASSERT (SELECT username='Legacy row' FROM public.users WHERE id=a), 'Legacy data changed';

  -- Rejoin restores visibility; archive revokes it even if membership rows remain.
  INSERT INTO public.room_members(room_id,user_id) VALUES(r2,b);
  ASSERT pg_temp.visible(a,b);
  UPDATE public.rooms SET mvp_archived_at=clock_timestamp() WHERE id=r2;
  ASSERT NOT pg_temp.visible(a,b);
  ASSERT pg_temp.visible(a,a);
  -- Authenticated role with a missing subject fails closed.
  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims','{"role":"authenticated"}',true);
  SET LOCAL ROLE authenticated;
  ASSERT NOT EXISTS(SELECT id FROM public.profiles);
  RESET ROLE;
END $$;
ROLLBACK;
