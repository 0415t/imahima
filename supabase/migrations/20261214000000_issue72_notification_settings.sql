-- Issue #72. Defaults preserve existing behavior. Never enables production Push.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $guard$ BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'Expected postgres execution role'; END IF;
END $guard$;
CREATE SCHEMA notification_settings_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA notification_settings_private FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE notification_settings_private.settings (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 member_free boolean NOT NULL DEFAULT true,
 chat_message boolean NOT NULL DEFAULT true,
 free_end boolean NOT NULL DEFAULT true,
 member_free_blocked_through timestamptz,
 chat_message_blocked_through timestamptz,
 free_end_blocked_through timestamptz
);
ALTER TABLE notification_settings_private.settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON notification_settings_private.settings FROM PUBLIC,anon,authenticated,service_role;

-- Only the authenticated API gateway may supply p_actor. No client-chosen actor RPC.
CREATE FUNCTION public.notification_settings_for_user(p_actor uuid,p_patch jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET row_security=off SET lock_timeout='1500ms' AS $$
DECLARE result jsonb;
BEGIN
 IF p_actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor) THEN
   RAISE EXCEPTION 'Profile required' USING ERRCODE='22023';
 END IF;
 IF p_patch IS NOT NULL THEN
   IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN
     RAISE EXCEPTION 'Invalid notification settings' USING ERRCODE='22023';
   END IF;
   IF p_patch='{}'::jsonb OR (p_patch-ARRAY['member_free','chat_message','free_end'])<>'{}'::jsonb
     OR EXISTS(SELECT 1 FROM jsonb_each(p_patch) e WHERE jsonb_typeof(e.value)<>'boolean') THEN
     RAISE EXCEPTION 'Invalid notification settings' USING ERRCODE='22023';
   END IF;
   -- ON CONFLICT locks the latest row. Omitted fields retain their current value,
   -- including when independent requests started from the same old snapshot.
   INSERT INTO notification_settings_private.settings AS s(user_id,member_free,chat_message,free_end,member_free_blocked_through,chat_message_blocked_through,free_end_blocked_through)
     VALUES(p_actor,coalesce((p_patch->>'member_free')::boolean,true),
       coalesce((p_patch->>'chat_message')::boolean,true),coalesce((p_patch->>'free_end')::boolean,true),
       CASE WHEN p_patch->>'member_free'='false' THEN clock_timestamp() END,
       CASE WHEN p_patch->>'chat_message'='false' THEN clock_timestamp() END,
       CASE WHEN p_patch->>'free_end'='false' THEN clock_timestamp() END)
   ON CONFLICT(user_id) DO UPDATE SET
     member_free=coalesce((p_patch->>'member_free')::boolean,s.member_free),
     chat_message=coalesce((p_patch->>'chat_message')::boolean,s.chat_message),
     free_end=coalesce((p_patch->>'free_end')::boolean,s.free_end),
     -- These expressions use the latest locked old row, not the request's
     -- initial snapshot. Retain an OFF interval even if no worker observed it.
     member_free_blocked_through=CASE WHEN p_patch ? 'member_free' AND
       (NOT (p_patch->>'member_free')::boolean OR NOT s.member_free)
       THEN greatest(s.member_free_blocked_through,clock_timestamp()) ELSE s.member_free_blocked_through END,
     chat_message_blocked_through=CASE WHEN p_patch ? 'chat_message' AND
       (NOT (p_patch->>'chat_message')::boolean OR NOT s.chat_message)
       THEN greatest(s.chat_message_blocked_through,clock_timestamp()) ELSE s.chat_message_blocked_through END,
     free_end_blocked_through=CASE WHEN p_patch ? 'free_end' AND
       (NOT (p_patch->>'free_end')::boolean OR NOT s.free_end)
       THEN greatest(s.free_end_blocked_through,clock_timestamp()) ELSE s.free_end_blocked_through END;
 END IF;
 SELECT jsonb_build_object('member_free',member_free,'chat_message',chat_message,'free_end',free_end)
   INTO result FROM notification_settings_private.settings WHERE user_id=p_actor;
 RETURN coalesce(result,'{"member_free":true,"chat_message":true,"free_end":true}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.notification_settings_for_user(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.notification_settings_for_user(uuid,jsonb) TO service_role;

-- Delivery authorization replacement is appended below. Existing signature,
-- owner, ACL and installation/lease/deadline checks remain unchanged.
CREATE OR REPLACE FUNCTION public.authorize_notification_delivery(p_kind text,p_notification uuid,p_lease uuid,p_after uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET row_security = off SET lock_timeout = '1500ms' AS $$
DECLARE recipient uuid;
DECLARE occurred timestamptz;
DECLARE due_at timestamptz;
DECLARE lease_until timestamptz;
DECLARE owned boolean;
DECLARE valid boolean;
DECLARE candidate_ids uuid[];
DECLARE cursor_id uuid;
DECLARE deliveries jsonb;
DECLARE setting_enabled boolean;
DECLARE blocked_through timestamptz;
DECLARE preference_occurred timestamptz;
BEGIN
    CASE p_kind
    WHEN 'free_end' THEN
        SELECT c.user_id,least(c.created_at,c.free_until-interval '5 minutes'),c.free_until,
            -- The reminder logically occurs when its window opens, even if a
            -- stopped worker creates the claim after ON. Clamp short timers to
            -- their actual free-period start, not a fictitious earlier window.
            least(c.created_at,greatest(c.free_until-interval '5 minutes',coalesce((
              SELECT max(e.occurred_at) FROM public.member_free_events e
              JOIN public.profiles p ON p.id=e.actor_user_id AND p.free_period_id=e.actor_period_id
              WHERE e.actor_user_id=c.user_id),'-infinity'::timestamptz)))
            INTO recipient,occurred,due_at,preference_occurred FROM public.free_end_notification_claims c WHERE c.id=p_notification;
    WHEN 'member_free' THEN
        SELECT n.recipient_user_id,e.occurred_at INTO recipient,occurred FROM public.member_free_notifications n
            JOIN public.member_free_events e ON e.id=n.event_id WHERE n.id=p_notification;
    WHEN 'chat_message' THEN
        SELECT n.recipient_user_id,n.message_created_at,n.expires_at INTO recipient,occurred,due_at
            FROM public.chat_message_notifications n WHERE n.id=p_notification;
    ELSE
        RAISE EXCEPTION 'Invalid notification type' USING ERRCODE='22023';
    END CASE;
    IF p_kind<>'free_end' THEN preference_occurred:=occurred; END IF;
    SELECT array_agg(c.id ORDER BY c.id) INTO candidate_ids FROM (
        SELECT t.id FROM public.user_device_tokens t WHERE t.user_id=recipient AND (p_after IS NULL OR t.id>p_after)
        ORDER BY t.id LIMIT 100
    ) c;
    -- Lock in UUID order, before reading the final binding and token snapshot.
    -- Logout and managed token registration lock the same installation row.
    PERFORM 1 FROM push_private.installations i
        WHERE i.installation_id IN (SELECT t.installation_id FROM public.user_device_tokens t WHERE t.id=ANY(candidate_ids))
        ORDER BY i.installation_id FOR UPDATE;
    CASE p_kind
    WHEN 'free_end' THEN
        PERFORM 1 FROM public.free_end_notification_claims WHERE id=p_notification FOR UPDATE;
        SELECT v.owned,v.still_valid,c.lease_expires_at INTO owned,valid,lease_until
            FROM public.free_end_notification_claims c
            CROSS JOIN LATERAL public.validate_free_end_notification(c.id,p_lease) v WHERE c.id=p_notification;
    WHEN 'member_free' THEN
        PERFORM 1 FROM public.member_free_notifications WHERE id=p_notification FOR UPDATE;
        SELECT v.owned,v.still_valid
            AND (a.free_until IS NULL OR a.free_until>clock_timestamp())
            AND (b.free_until IS NULL OR b.free_until>clock_timestamp()),n.lease_expires_at INTO owned,valid,lease_until
            FROM public.member_free_notifications n
            JOIN public.member_free_events e ON e.id=n.event_id
            JOIN public.profiles a ON a.id=e.actor_user_id
            JOIN public.profiles b ON b.id=n.recipient_user_id
            CROSS JOIN LATERAL public.validate_member_free_notification(n.id,p_lease) v WHERE n.id=p_notification;
    WHEN 'chat_message' THEN
        PERFORM 1 FROM public.chat_message_notifications WHERE id=p_notification FOR UPDATE;
        SELECT v.owned,v.still_valid,n.lease_expires_at INTO owned,valid,lease_until
            FROM public.chat_message_notifications n
            CROSS JOIN LATERAL public.validate_chat_message_notification(n.id,p_lease) v WHERE n.id=p_notification;
    END CASE;
    IF owned IS DISTINCT FROM true OR valid IS DISTINCT FROM true OR lease_until IS NULL
        OR lease_until<=clock_timestamp() OR (due_at IS NOT NULL AND due_at<=clock_timestamp()) THEN
        RETURN jsonb_build_object('eligible',false,'targets','[]'::jsonb,'cursor',NULL);
    END IF;
    -- Create the default row even for previously unset users so a concurrent
    -- PATCH and this decision serialize on one row. Only this shared row lock
    -- defines the preference decision; external sends occur after commit.
    INSERT INTO notification_settings_private.settings(user_id) VALUES(recipient) ON CONFLICT DO NOTHING;
    SELECT CASE p_kind WHEN 'member_free' THEN s.member_free WHEN 'chat_message' THEN s.chat_message
      WHEN 'free_end' THEN s.free_end END,
      CASE p_kind WHEN 'member_free' THEN s.member_free_blocked_through
        WHEN 'chat_message' THEN s.chat_message_blocked_through WHEN 'free_end' THEN s.free_end_blocked_through END
      INTO setting_enabled,blocked_through
      FROM notification_settings_private.settings s WHERE s.user_id=recipient FOR SHARE;
    -- Waiting for a concurrent preference update must not extend a lease or
    -- provider deadline that was valid before the settings lock was obtained.
    IF lease_until<=clock_timestamp() OR (due_at IS NOT NULL AND due_at<=clock_timestamp()) THEN
      RETURN jsonb_build_object('eligible',false,'targets','[]'::jsonb,'cursor',NULL);
    END IF;
    IF setting_enabled IS DISTINCT FROM true OR preference_occurred IS NULL
      OR (blocked_through IS NOT NULL AND preference_occurred<=blocked_through) THEN
      CASE p_kind
      WHEN 'free_end' THEN
        UPDATE public.free_end_notification_claims SET status='cancelled',lease_expires_at=NULL,
          last_error='Notification preference disabled',updated_at=clock_timestamp()
          WHERE id=p_notification AND status='processing' AND lease_token=p_lease;
      WHEN 'member_free' THEN
        UPDATE public.member_free_notifications SET status='cancelled',lease_expires_at=NULL,
          last_error='Notification preference disabled',updated_at=clock_timestamp()
          WHERE id=p_notification AND status='processing' AND lease_token=p_lease;
      WHEN 'chat_message' THEN
        UPDATE public.chat_message_notifications SET status='cancelled',lease_expires_at=NULL,
          last_error='Notification preference disabled',updated_at=clock_timestamp()
          WHERE id=p_notification AND status='processing' AND lease_token=p_lease;
      END CASE;
      RETURN jsonb_build_object('eligible',false,'targets','[]'::jsonb,'cursor',NULL);
    END IF;
    SELECT jsonb_agg(jsonb_build_object('id',t.id,'userId',t.user_id,'token',t.expo_push_token,
        'installationId',t.installation_id,'generation',t.generation::text,
        'revision',t.registration_revision::text,'version',t.delivery_version) ORDER BY t.id)
    INTO deliveries FROM public.user_device_tokens t
    LEFT JOIN push_private.installation_bindings b ON b.installation_id=t.installation_id
        AND b.generation=t.generation AND b.user_id=t.user_id
    WHERE t.id=ANY(candidate_ids) AND t.user_id=recipient
        AND b.generation IS NOT NULL AND b.fenced_at IS NULL AND b.created_at<=occurred AND t.registration_revision>0;
    IF cardinality(candidate_ids)=100 THEN cursor_id:=candidate_ids[100]; END IF;
    RETURN jsonb_build_object('eligible',true,'targets',coalesce(deliveries,'[]'::jsonb),'cursor',cursor_id);
END $$;


-- Record confirmed acceptance for a page authorized before a later OFF.
-- Only the same lease can acknowledge; failure cannot reopen cancelled work.
create or replace function public.complete_free_end_notification(
  p_claim_id uuid,
  p_lease_token uuid,
  p_status text,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated_rows integer;
begin
  if p_claim_id is null or p_lease_token is null then
    raise exception 'p_claim_id and p_lease_token are required';
  end if;
  if p_status not in ('sent', 'failed', 'cancelled') then
    raise exception 'p_status must be one of: sent, failed, cancelled';
  end if;

  update public.free_end_notification_claims c
  set status = p_status,
      sent_at = case when p_status = 'sent' then now() else c.sent_at end,
      last_error = case when p_status = 'failed' then p_error else c.last_error end,
      lease_expires_at = null,
      updated_at = now()
  where c.id = p_claim_id
    and c.lease_token = p_lease_token
    and (c.status = 'processing' or (p_status='sent' and c.status='cancelled'
      and c.last_error='Notification preference disabled'));

  get diagnostics updated_rows = row_count;
  return updated_rows = 1;
end;
$$;

create or replace function public.complete_member_free_notification(
  p_notification uuid, p_lease_token uuid, p_status text, p_error text default null, p_accepted_count integer default 0
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if p_notification is null or p_lease_token is null or p_status is null
     or p_status not in ('sent', 'failed', 'cancelled') or p_accepted_count is null or p_accepted_count < 0
     or (p_status = 'sent' and p_accepted_count = 0) or (p_status <> 'sent' and p_accepted_count <> 0) then
    raise exception 'Invalid member-free completion';
  end if;
  update public.member_free_notifications n set
    status = case when p_status = 'failed' and n.attempts >= n.max_attempts then 'exhausted' else p_status end,
    accepted_count = p_accepted_count, last_error = left(p_error, 1000),
    sent_at = case when p_status = 'sent' then now() else null end,
    next_attempt_at = case when p_status = 'failed'
      then now() + make_interval(secs => least(300, 5 * power(2, n.attempts - 1))::integer)
      else n.next_attempt_at end,
    lease_expires_at = null, updated_at = now()
  where n.id = p_notification and n.lease_token = p_lease_token and (n.status = 'processing' or (p_status='sent' and n.status='cancelled'
    and n.last_error='Notification preference disabled'));
  -- lease期限切れでも再確保されていなければ完了可（受付後の不要な再送を抑える）。
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;


COMMIT;
