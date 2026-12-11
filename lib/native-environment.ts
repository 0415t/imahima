import Constants from 'expo-constants';

// The same dependency-free CommonJS policy is consumed by app.config at build time.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { isAllowedMobileApi } = require('./api-transport-policy.cjs') as {
    isAllowedMobileApi(raw: string, environment: string, developmentApiOrigin?: string): boolean;
};

type NativeEnvironment = Readonly<{ environment: 'development' | 'preview' | 'production'; supabaseUrl: string; supabaseAnonKey: string; apiUrl: string; developmentApiOrigin?: string }>;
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
    const environment = String(manifest.mobileEnvironment);
    if (environment === 'development' && snapshot!.developmentApiOrigin !== bundled.developmentApiOrigin) {
        throw new Error('Native environment mismatch: developmentApiOrigin');
    }
    if (environment !== 'development' && snapshot!.developmentApiOrigin !== undefined) {
        throw new Error('Native environment mismatch: developmentApiOrigin');
    }
    if (!isAllowedMobileApi(snapshot!.apiUrl!, environment, snapshot!.developmentApiOrigin)) {
        throw new Error('Native environment mismatch: apiUrl');
    }
    return Object.freeze({
        supabaseUrl: snapshot!.supabaseUrl!,
        supabaseAnonKey: snapshot!.supabaseAnonKey!,
        apiUrl: snapshot!.apiUrl!,
        environment: manifest!.mobileEnvironment as NativeEnvironment['environment'],
        ...(environment === 'development' && typeof snapshot!.developmentApiOrigin === 'string'
            ? { developmentApiOrigin: snapshot!.developmentApiOrigin } : {}),
    });
}

// These are the only native client reads of the three Expo public settings.
// Expo SDK57 may resolve them through expo/virtual/env in dev and inline them in release.
export const nativeEnvironment = readNativeEnvironment(Constants.expoConfig?.extra, {
    supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
    supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    developmentApiOrigin: process.env.EXPO_PUBLIC_DEV_API_ORIGIN,
});
