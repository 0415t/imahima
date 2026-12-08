const { configureMobileBuild } = require('./scripts/mobile-build-config.cjs');

module.exports = ({ config }) => configureMobileBuild({
    ...config,
    android: {
        ...config.android,
        googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? './google-services.json',
    },
}, process.env);
