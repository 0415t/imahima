import type { Session } from '@supabase/supabase-js';
import type * as Notifications from 'expo-notifications';
import { useRootNavigationState, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';

import { createChatNotificationResponseHandler, notificationAuthenticationTime } from '@/lib/chat-notification-response';
import { getGroup } from '@/lib/groups-api';
import { logoutFlow } from '@/lib/logout';
import { jwtSessionId } from '@/lib/session-identity';
import { supabase } from '@/lib/supabase';

// Mounted only on Android, after the existing authentication gate has opened.
export function AndroidChatNotificationNavigation({ session, revision, registrationRevision }: {
  session: Session; revision: number; registrationRevision: number;
}) {
  const router = useRouter();
  const navigationKey = useRootNavigationState()?.key;
  const handledNotifications = useRef(new Set<string>());
  const userId = session.user.id;
  const sessionId = jwtSessionId(session.access_token);

  useEffect(() => {
    if (!navigationKey || !sessionId || !supabase) return;
    const client = supabase;
    // Never load native notifications on Web. A separate listener leaves all
    // existing free-end action handling (including iOS) untouched.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const notifications: typeof Notifications = require('expo-notifications');
    let active = true;
    const isReady = () => active && logoutFlow.revision() === revision
      && !logoutFlow.isBlocked() && !logoutFlow.isAuthenticating();
    const handle = createChatNotificationResponseHandler({
      defaultAction: notifications.DEFAULT_ACTION_IDENTIFIER,
      handledNotifications: handledNotifications.current,
      isReady,
      async currentSession() {
        if (!isReady()) return null;
        const { data, error } = await client.auth.getSession();
        const current = data.session;
        if (error || !current || !isReady() || current.user.id !== userId ||
            jwtSessionId(current.access_token) !== sessionId) return null;
        return { userId, sessionId, revision, signedInAt: notificationAuthenticationTime(current.access_token) };
      },
      canUseNotification: time => logoutFlow.canUseNotification(time),
      getGroup,
      navigate: id => router.push({ pathname: '/(tabs)/groups/[id]/chat', params: { id } }),
    });
    const process = async (response: Notifications.NotificationResponse) => {
      if (response.actionIdentifier !== notifications.DEFAULT_ACTION_IDENTIFIER ||
          response.notification.request.content.data?.type !== 'chat_message') return;
      const result = await handle(response);
      // Keep deferred responses for registration completion or a later launch.
      if (result === 'deferred' || !isReady()) return;
      const last = await notifications.getLastNotificationResponseAsync();
      if (isReady() && last?.notification.request.identifier === response.notification.request.identifier &&
          last.actionIdentifier === response.actionIdentifier) await notifications.clearLastNotificationResponseAsync();
    };
    const safely = (response: Notifications.NotificationResponse) => {
      void process(response).catch(() => console.warn('[push] Chat notification action unavailable'));
    };
    const listener = notifications.addNotificationResponseReceivedListener(safely);
    void notifications.getLastNotificationResponseAsync().then(response => {
      if (response && isReady()) safely(response);
    }).catch(() => console.warn('[push] Chat launch notification unavailable'));
    return () => { active = false; listener.remove(); };
  }, [navigationKey, registrationRevision, revision, router, sessionId, userId]);
  return null;
}
