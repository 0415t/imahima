import { createClient } from '@supabase/supabase-js';
import authStorage from './auth-storage';
import { scrubAuthCredentialsFromUrl } from './auth-url';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

// Confirmation links must not leave session tokens in the address bar or history.
if (typeof window !== 'undefined') scrubAuthCredentialsFromUrl(window.location, window.history);

export const hasSupabaseConfig = Boolean(supabaseUrl && supabaseAnonKey);

export function createSupabaseClient(url: string, anonKey: string) {
    return createClient(url, anonKey, {
        auth: {
            autoRefreshToken: typeof window !== 'undefined',
            persistSession: true,
            detectSessionInUrl: false,
            storage: authStorage,
        },
    });
}

export const supabase = hasSupabaseConfig ? createSupabaseClient(supabaseUrl!, supabaseAnonKey!) : null;
