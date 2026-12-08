import { createClient, type SupabaseClientOptions } from '@supabase/supabase-js';

type ClientStorage = NonNullable<NonNullable<SupabaseClientOptions<'public'>['auth']>['storage']>;

// Kept platform-neutral so isolated integration checks can provide their own storage.
export function createSupabaseClient(url: string, anonKey: string, storage: ClientStorage) {
    return createClient(url, anonKey, {
        auth: {
            autoRefreshToken: false,
            persistSession: true,
            detectSessionInUrl: false,
            storage,
        },
    });
}
