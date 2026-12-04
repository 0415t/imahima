BEGIN;
DO $$
DECLARE a uuid:='a7211111-1111-4111-8111-111111111111';
 b uuid:='a7222222-2222-4222-8222-222222222222'; c uuid:='a7233333-3333-4333-8333-333333333333';
 r uuid:='a7244444-4444-4444-8444-444444444444'; result jsonb; new_room uuid;
BEGIN
 ASSERT NOT has_function_privilege('authenticated','public.group_mvp_execute(text,uuid,jsonb)','execute');
 ASSERT NOT has_function_privilege('anon','public.group_mvp_execute(text,uuid,jsonb)','execute');
 SET LOCAL ROLE service_role;
 result:=public.group_mvp_execute('list',a,'{"limit":1}');
 ASSERT length(result#>>'{data,groups,0,name}')=100, 'Legacy name was rewritten';
 ASSERT (result#>>'{data,groups,0,member_count}')::int=2;
 ASSERT (result#>>'{data,groups,0,free_count}')::int=0;
 result:=public.group_mvp_execute('invite',b,jsonb_build_object('room_id',r));
 ASSERT result#>>'{data,invite_code}'='OldAb2';
 ASSERT public.group_mvp_execute('invite',c,jsonb_build_object('room_id',r))->>'status'='404';
 ASSERT public.group_mvp_execute('rename',b,jsonb_build_object('room_id',r,'name','Denied'))->>'status'='403';
 ASSERT public.group_mvp_execute('rename',a,jsonb_build_object('room_id',r,'name',repeat('x',31)))->>'status'='400';
 ASSERT public.group_mvp_execute('create',a,jsonb_build_object('name',repeat('x',31)))->>'status'='400';
 result:=public.group_mvp_execute('rename',a,jsonb_build_object('room_id',r,'name',repeat(chr(128512),30)));
 ASSERT result->>'status'='200';
 ASSERT char_length(result#>>'{data,group,name}')=30;
 result:=public.group_mvp_execute('create',a,'{"name":"Another"}');
 ASSERT result->>'status'='201'; new_room:=(result#>>'{data,group,id}')::uuid;
 result:=public.group_mvp_execute('list',a,'{"limit":1}');
 ASSERT jsonb_array_length(result#>'{data,groups}')=1 AND result#>>'{data,next_offset}'='1';
 ASSERT public.group_mvp_execute('list',c,'{}')#>'{data,groups}'='[]'::jsonb;
 RESET ROLE;
 UPDATE public.profiles SET is_free=true,free_until=NULL WHERE id=a;
 UPDATE public.profiles SET is_free=true,free_until=now()-interval '1 second' WHERE id=b;
 SET LOCAL ROLE service_role;
 result:=public.group_mvp_execute('list',b,'{}');
 ASSERT (result#>>'{data,groups,0,free_count}')::int=1, 'Expired status counted';
 PERFORM public.group_mvp_execute('leave',a,jsonb_build_object('room_id',r));
 ASSERT public.group_mvp_execute('rename',a,jsonb_build_object('room_id',r,'name','Denied'))->>'status'='404';
 ASSERT public.group_mvp_execute('invite',b,jsonb_build_object('room_id',r))->>'status'='200';
 PERFORM public.group_mvp_execute('leave',b,jsonb_build_object('room_id',r));
 ASSERT public.group_mvp_execute('invite',b,jsonb_build_object('room_id',r))->>'status'='404';
 RESET ROLE;
 ASSERT (SELECT room_key='OldAb2' AND mvp_archived_at IS NOT NULL FROM public.rooms WHERE id=r);
 -- Counts must not silently stop at the members API's default 50-item page.
 INSERT INTO auth.users(id,raw_user_meta_data)
 SELECT md5('issue72-member-'||g)::uuid,'{"username":"Member"}'::jsonb FROM generate_series(1,60) g;
 INSERT INTO public.room_members(room_id,user_id,role)
 SELECT new_room,md5('issue72-member-'||g)::uuid,'member' FROM generate_series(1,60) g;
 SET LOCAL ROLE service_role;
 result:=public.group_mvp_execute('list',a,'{"limit":1}');
 ASSERT (result#>>'{data,groups,0,member_count}')::int=61, 'Count limited to a member page';
 RESET ROLE;
END $$;
ROLLBACK;
