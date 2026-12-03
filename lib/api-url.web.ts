import { normalizeApiBase } from './api-base';

// Production Web is served by the API itself, so it always talks to its own origin and
// no API URL is baked into the bundle. Development keeps EXPO_PUBLIC_API_URL.
export function apiBaseUrl() {
    if (__DEV__) return normalizeApiBase(process.env.EXPO_PUBLIC_API_URL);
    if (typeof window === 'undefined') return undefined;
    return normalizeApiBase(window.location.origin);
}
