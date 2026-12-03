import { normalizeApiBase } from './api-base';

// Native and development builds use the configured server origin. Web builds use api-url.web.ts.
export function apiBaseUrl() {
    return normalizeApiBase(process.env.EXPO_PUBLIC_API_URL);
}
