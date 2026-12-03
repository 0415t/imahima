const credentialKeys = /(?:^|&)(?:access_token|refresh_token|provider_token|provider_refresh_token|token_hash|error|error_code|error_description)=/;

// Email-confirmation links can land on the site with session tokens in the URL
// fragment. Web sign-in is manual after confirmation, so those tokens are never
// consumed (detectSessionInUrl is off); drop them from the address bar and history.
export function scrubAuthCredentialsFromUrl(location: { pathname: string; search: string; hash: string },
    history: { replaceState(state: unknown, unused: string, url: string): void }): boolean {
    const fragment = location.hash.replace(/^#/, '');
    if (!credentialKeys.test(fragment)) return false;
    history.replaceState(null, '', location.pathname + location.search);
    return true;
}
