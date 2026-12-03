// Normalizes a server origin (or an origin that already ends in /api) to the API base URL
// without a trailing slash, so joining "/path" can neither drop nor duplicate "/api".
export function normalizeApiBase(raw: string | undefined): string | undefined {
    const value = raw?.trim();
    if (!value) return undefined;
    let url: URL;
    try { url = new URL(value); } catch { return value; }
    url.search = '';
    url.hash = '';
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = /(?:^|\/)api$/.test(path) ? path : `${path}/api`;
    return url.href.replace(/\/$/, '');
}
