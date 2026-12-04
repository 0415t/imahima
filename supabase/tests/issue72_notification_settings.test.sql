BEGIN;
DO $$
DECLARE a uuid:='a7211111-1111-4111-8111-111111111111'; b uuid:='a7222222-2222-4222-8222-222222222222';
 c uuid:='a7233333-3333-4333-8333-333333333333';
 r uuid:='a7244444-4444-4444-8444-444444444444'; n record; decision jsonb;
BEGIN
 ASSERT NOT has_function_privilege('anon','public.notification_settings_for_user(uuid,jsonb)','execute');
 ASSERT NOT has_function_privilege('authenticated','public.notification_settings_for_user(uuid,jsonb)','execute');
 ASSERT NOT has_schema_privilege('authenticated','notification_settings_private','usage');
 ASSERT NOT has_table_privilege('service_role','notification_settings_private.settings','select');
 SET LOCAL ROLE service_role;
 ASSERT public.notification_settings_for_user(a)='{"member_free":true,"chat_message":true,"free_end":true}'::jsonb;
 ASSERT public.notification_settings_for_user(c,'{"member_free":false}')->>'member_free'='false';
 ASSERT public.notification_settings_for_user(c,'{"chat_message":false}')->>'member_free'='false';
 ASSERT public.notification_settings_for_user(c)->>'free_end'='true';
 ASSERT public.notification_settings_for_user(b)->>'member_free'='true';
 BEGIN PERFORM public.notification_settings_for_user(a,'{"free_end":null}'); RAISE EXCEPTION 'null accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.notification_settings_for_user(a,'{"user_id":true}'); RAISE EXCEPTION 'unknown field accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM public.notification_settings_for_user(a,'{"member_free":true,"chat_message":true,"free_end":true}');
 PERFORM public.set_profile_is_free(a,true,4);
 PERFORM public.set_profile_is_free(b,true,4);
 PERFORM public.chat_send_message(b,r,'Hello',gen_random_uuid());
 RESET ROLE;
 -- Exercise real validators and the unchanged legacy authorization entry point,
 -- using valid leases but no external tokens or network send.
 INSERT INTO public.free_end_notification_claims(user_id,free_until,status,lease_token,lease_expires_at)
 SELECT a,free_until,'processing',gen_random_uuid(),clock_timestamp()+interval '1 minute'
 FROM public.profiles WHERE id=a ON CONFLICT(user_id,free_until) DO UPDATE SET
 status='processing',lease_token=gen_random_uuid(),lease_expires_at=clock_timestamp()+interval '1 minute';
 UPDATE public.member_free_notifications SET status='processing',lease_token=gen_random_uuid(),
 lease_expires_at=clock_timestamp()+interval '1 minute' WHERE recipient_user_id=a;
 UPDATE public.chat_message_notifications SET status='processing',lease_token=gen_random_uuid(),
 lease_expires_at=clock_timestamp()+interval '1 minute' WHERE recipient_user_id=a;
 SELECT id,lease_token INTO n FROM public.chat_message_notifications WHERE recipient_user_id=a LIMIT 1;
 ASSERT NOT has_function_privilege('authenticated','public.validate_chat_message_notification_v2(uuid,uuid)','execute');
 -- remaining_ms is evaluated using clock_timestamp separately in each call.
 ASSERT (SELECT to_jsonb(v)-ARRAY['group_name','remaining_ms'] FROM public.validate_chat_message_notification_v2(n.id,n.lease_token) v)
   =(SELECT to_jsonb(v)-'remaining_ms' FROM public.validate_chat_message_notification(n.id,n.lease_token) v), 'Old validation contract changed';
 ASSERT (SELECT group_name FROM public.validate_chat_message_notification_v2(n.id,n.lease_token))=(SELECT room_name FROM public.rooms WHERE id=r);
 FOR n IN
 SELECT 'free_end' AS kind,id,lease_token FROM public.free_end_notification_claims WHERE user_id=a
 UNION ALL SELECT 'member_free',id,lease_token FROM public.member_free_notifications WHERE recipient_user_id=a
 UNION ALL SELECT 'chat_message',id,lease_token FROM public.chat_message_notifications WHERE recipient_user_id=a
 LOOP
   SET LOCAL ROLE service_role;
   decision:=public.authorize_notification_delivery(n.kind,n.id,n.lease_token);
   ASSERT decision->>'eligible'='true', 'Valid lease unexpectedly rejected';
   PERFORM public.notification_settings_for_user(a,jsonb_build_object(n.kind,false));
   decision:=public.authorize_notification_delivery(n.kind,n.id,n.lease_token);
   ASSERT decision='{"eligible":false,"targets":[],"cursor":null}'::jsonb;
   PERFORM public.notification_settings_for_user(a,jsonb_build_object(n.kind,true));
   ASSERT public.authorize_notification_delivery(n.kind,n.id,n.lease_token)->>'eligible'='false', 'Cancelled notification revived';
   RESET ROLE;
 END LOOP;
 ASSERT (SELECT count(*) FROM public.free_end_notification_claims WHERE user_id=a AND status='cancelled')>0;
 ASSERT (SELECT count(*) FROM public.member_free_notifications WHERE recipient_user_id=a AND status='cancelled')>0;
 ASSERT (SELECT count(*) FROM public.chat_message_notifications WHERE recipient_user_id=a AND status='cancelled')>0;
 -- A previous page may already have been accepted by Expo before a later
 -- authorization observes OFF. Keep that historical acknowledgement; never
 -- reopen the cancelled notification for retry or accept a superseded lease.
 FOR n IN
 SELECT 'free_end' AS kind,id,lease_token FROM public.free_end_notification_claims WHERE user_id=a
 UNION ALL SELECT 'member_free',id,lease_token FROM public.member_free_notifications WHERE recipient_user_id=a
 UNION ALL SELECT 'chat_message',id,lease_token FROM public.chat_message_notifications WHERE recipient_user_id=a
 LOOP
   IF n.kind='free_end' THEN
     ASSERT NOT public.complete_free_end_notification(n.id,n.lease_token,'failed');
     ASSERT NOT public.complete_free_end_notification(n.id,gen_random_uuid(),'sent');
     ASSERT public.complete_free_end_notification(n.id,n.lease_token,'sent');
   ELSIF n.kind='member_free' THEN
     ASSERT NOT public.complete_member_free_notification(n.id,n.lease_token,'failed',NULL,0);
     ASSERT NOT public.complete_member_free_notification(n.id,gen_random_uuid(),'sent',NULL,1);
     ASSERT public.complete_member_free_notification(n.id,n.lease_token,'sent',NULL,1);
   ELSE
     ASSERT NOT public.complete_chat_message_notification(n.id,gen_random_uuid(),'sent',NULL,1);
     ASSERT public.complete_chat_message_notification(n.id,n.lease_token,'sent',NULL,1);
   END IF;
   ASSERT public.authorize_notification_delivery(n.kind,n.id,n.lease_token)->>'eligible'='false';
 END LOOP;
 -- A missing or broken preference store must throw, never return authorization.
 UPDATE public.free_end_notification_claims SET status='processing',lease_token=gen_random_uuid(),
   lease_expires_at=clock_timestamp()+interval '1 minute' WHERE user_id=a;
 SELECT id,lease_token INTO n FROM public.free_end_notification_claims WHERE user_id=a;
 DROP TABLE notification_settings_private.settings;
 BEGIN
   PERFORM public.authorize_notification_delivery('free_end',n.id,n.lease_token);
   RAISE EXCEPTION 'Authorization succeeded with unavailable settings';
 EXCEPTION WHEN undefined_table THEN NULL; END;
END $$;
ROLLBACK;
