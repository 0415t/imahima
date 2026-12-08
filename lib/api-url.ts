import { nativeEnvironment } from './native-environment';
import { normalizeApiBase } from './api-base';

// Native and development builds use the configured server origin. Web builds use api-url.web.ts.
export function apiBaseUrl() {
    return normalizeApiBase(nativeEnvironment.apiUrl);
}
