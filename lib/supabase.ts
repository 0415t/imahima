import { nativeEnvironment } from './native-environment';
import { createClient } from '@supabase/supabase-js';
import authStorage from './auth-storage';

const supabaseUrl = nativeEnvironment.supabaseUrl;
const supabaseAnonKey = nativeEnvironment.supabaseAnonKey;

export const hasSupabaseConfig = Boolean(supabaseUrl && supabaseAnonKey);

export function createSupabaseClient(url: string, anonKey: string) {
    return createClient(url, anonKey, {
        auth: {
            autoRefreshToken: false,
            persistSession: true,
            detectSessionInUrl: false,
            storage: authStorage,
        },
    });
}

export const supabase = hasSupabaseConfig
    ? createSupabaseClient(supabaseUrl!, supabaseAnonKey!)
    : null;
