-- Additive RPC: preserve the original validation signature for old workers and
-- authorize_notification_delivery. New workers require this migration first.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $guard$ BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'Expected postgres execution role'; END IF;
END $guard$;
CREATE FUNCTION public.validate_chat_message_notification_v2(p_notification uuid,p_lease_token uuid)
RETURNS TABLE(owned boolean,still_valid boolean,sender_name text,message_body text,
 remaining_ms double precision,expiration bigint,group_name text)
LANGUAGE sql SECURITY DEFINER SET search_path='' SET row_security=off AS $$
 SELECT v.owned,v.still_valid,v.sender_name,v.message_body,v.remaining_ms,v.expiration,r.room_name
 FROM public.validate_chat_message_notification(p_notification,p_lease_token) v
 JOIN public.chat_message_notifications n ON n.id=p_notification
 JOIN public.rooms r ON r.id=n.room_id;
$$;
REVOKE ALL ON FUNCTION public.validate_chat_message_notification_v2(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.validate_chat_message_notification_v2(uuid,uuid) TO service_role;
COMMIT;
