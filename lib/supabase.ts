import { nativeEnvironment } from './native-environment';
import authStorage from './auth-storage';
import { createSupabaseClient } from './supabase-client';

export { createSupabaseClient } from './supabase-client';

const supabaseUrl = nativeEnvironment.supabaseUrl;
const supabaseAnonKey = nativeEnvironment.supabaseAnonKey;

export const hasSupabaseConfig = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = hasSupabaseConfig
    ? createSupabaseClient(supabaseUrl!, supabaseAnonKey!, authStorage)
    : null;
