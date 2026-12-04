import { Router } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { authenticate } from './auth';
import { requestStep } from './timeouts';

export const notificationSettingKeys = ['member_free', 'chat_message', 'free_end'] as const;
export type NotificationSettings = Record<typeof notificationSettingKeys[number], boolean>;
export type NotificationSettingsDependencies = {
  getUserId: (token: string) => Promise<{ userId: string | null; error: unknown | null }>;
  execute: (actor: string, patch: Partial<NotificationSettings> | null) => Promise<NotificationSettings>;
};

export function notificationSettingsService(client: SupabaseClient, getUserId: NotificationSettingsDependencies['getUserId']): NotificationSettingsDependencies {
  return { getUserId, async execute(actor, patch) {
    const { data, error } = await client.rpc('notification_settings_for_user', { p_actor: actor, p_patch: patch });
    if (error || !data || notificationSettingKeys.some(key => typeof data[key] !== 'boolean')) {
      throw new Error('Notification settings unavailable');
    }
    return data;
  } };
}

export function notificationSettingsRouter(deps: NotificationSettingsDependencies) {
  const router = Router();
  for (const method of ['get', 'patch'] as const) {
    router[method]('/', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const token = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
      if (!token) { res.status(401).json({ error: 'Bearer token is required' }); return; }
      const auth = await authenticate(deps.getUserId, token);
      if (res.headersSent || res.destroyed) return;
      if (auth.status !== 200) {
        res.status(auth.status).json({ error: auth.status === 401 ? 'Invalid or expired access token' : 'Authentication unavailable' }); return;
      }
      const patch = method === 'patch' ? req.body : null;
      if (method === 'patch' && (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
          Object.keys(patch).length === 0 || Object.keys(patch).some(key =>
            !notificationSettingKeys.includes(key as typeof notificationSettingKeys[number]) || typeof patch[key] !== 'boolean'))) {
        res.status(400).json({ error: 'Expected one or more boolean notification settings' }); return;
      }
      try {
        const settings = await requestStep(() => deps.execute(auth.userId, patch));
        if (!res.headersSent && !res.destroyed) res.json(settings);
      } catch {
        if (!res.headersSent && !res.destroyed) res.status(503).json({ error: 'Notification settings unavailable' });
      }
    });
  }
  return router;
}
