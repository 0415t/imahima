import Constants from 'expo-constants';

type NativeEnvironment = Readonly<{ supabaseUrl: string; supabaseAnonKey: string; apiUrl: string }>;
function readNativeEnvironment(extra: unknown, bundled: Partial<NativeEnvironment>): NativeEnvironment {
    const manifest = extra as { mobileEnvironment?: unknown; mobileBuildSettings?: Partial<NativeEnvironment> } | null | undefined;
    if (!manifest || !['development', 'preview', 'production'].includes(String(manifest.mobileEnvironment))) {
        throw new Error('Native environment metadata is missing or invalid');
    }
    const snapshot = manifest.mobileBuildSettings;
    for (const field of ['supabaseUrl', 'supabaseAnonKey', 'apiUrl'] as const) {
        if (typeof snapshot?.[field] !== 'string' || !snapshot[field] || snapshot[field] !== bundled[field]) {
            // Never reflect URLs/keys or fallback to unvalidated per-file bundle values.
            throw new Error('Native environment mismatch: ' + field);
        }
    }
    return Object.freeze({
        supabaseUrl: snapshot!.supabaseUrl!,
        supabaseAnonKey: snapshot!.supabaseAnonKey!,
        apiUrl: snapshot!.apiUrl!,
    });
}

// These are the only native client reads of the three Expo public settings.
// Expo SDK57 may resolve them through expo/virtual/env in dev and inline them in release.
export const nativeEnvironment = readNativeEnvironment(Constants.expoConfig?.extra, {
    supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
    supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
});
