const { withAndroidManifest, withInfoPlist } = require('expo/config-plugins');

function applyAndroidManifest(manifest, enabled) {
    const application = manifest.manifest.application?.[0];
    if (!application) throw new Error('Android application manifest is missing');
    application.$ ??= {};
    application.$['android:usesCleartextTraffic'] = String(enabled);
    return manifest;
}
function applyInfoPlist(plist, enabled) {
    // Own the complete ATS policy so stale development exceptions cannot survive a release prebuild.
    plist.NSAppTransportSecurity = {
        NSAllowsArbitraryLoads: false,
        NSAllowsLocalNetworking: enabled,
    };
    if (enabled) {
        plist.NSLocalNetworkUsageDescription = 'Connect to the development API and Metro on your local network.';
    } else {
        delete plist.NSLocalNetworkUsageDescription;
    }
    return plist;
}
module.exports = function withDevelopmentLan(config, { enabled = false } = {}) {
    const allowLan = enabled === true;
    config = withAndroidManifest(config, mod => {
        mod.modResults = applyAndroidManifest(mod.modResults, allowLan);
        return mod;
    });
    return withInfoPlist(config, mod => {
        mod.modResults = applyInfoPlist(mod.modResults, allowLan);
        return mod;
    });
};
module.exports.applyAndroidManifest = applyAndroidManifest;
module.exports.applyInfoPlist = applyInfoPlist;
