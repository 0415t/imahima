'use strict';

const productionApi = 'https://dynamic-trust-production-98aaf997.up.railway.app';

function isPrivateIpv4(host) {
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
    const octets = host.split('.').map(Number);
    if (octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
    const [first, second] = octets;
    return first === 10 || (first === 172 && second >= 16 && second <= 31)
        || (first === 192 && second === 168);
}

function isAllowedDevelopmentHttp(protocol, hostname, environment) {
    return environment === 'development' && protocol === 'http:' && isPrivateIpv4(hostname);
}

function isCanonicalDevelopmentApiOrigin(raw) {
    if (typeof raw !== 'string' || raw !== raw.trim()) return false;
    let url;
    try { url = new URL(raw); } catch { return false; }
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
        && url.pathname === '/' && raw === url.origin;
}

function isAllowedMobileApi(raw, environment, developmentApiOrigin) {
    if (typeof raw !== 'string' || raw !== raw.trim() || !['development', 'preview', 'production'].includes(environment)) return false;
    if (developmentApiOrigin !== undefined && !isCanonicalDevelopmentApiOrigin(developmentApiOrigin)) return false;
    let url;
    try { url = new URL(raw); } catch { return false; }
    if (url.username || url.password || url.search || url.hash || !['/', '/api', '/api/'].includes(url.pathname)) return false;
    if (environment === 'production') return url.origin === productionApi;
    if (environment === 'development' && url.protocol === 'https:' && url.origin === developmentApiOrigin) return true;
    if (!isPrivateIpv4(url.hostname)) return false;
    return url.protocol === 'https:' || isAllowedDevelopmentHttp(url.protocol, url.hostname, environment);
}

module.exports = { isAllowedDevelopmentHttp, isAllowedMobileApi, isCanonicalDevelopmentApiOrigin };
