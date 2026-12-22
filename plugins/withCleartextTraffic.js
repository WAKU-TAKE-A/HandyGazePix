// Allow plain HTTP (cleartext) on Android.
//
// This app talks to LAN devices that only speak HTTP: network cameras
// (snapshot CGI / ONVIF snapshot URI, see src/platform/captureSources.ts,
// which defaults a bare host to http://) and the communication block's
// http protocol (src/platform/external.ts). Android 9+ blocks cleartext
// by default in release builds, which surfaces as fetch() failing with
// "Network request failed".
//
// app.json has no android.usesCleartextTraffic key in the Expo SDK 55
// config schema (@expo/config-types), so this cannot be set there
// directly; the supported routes are the expo-build-properties plugin
// or a local config plugin like this one. A local plugin keeps the
// dependency set unchanged, matching plugins/withOnnxruntimePackage.js.
//
// Native config change: takes effect only after prebuild regenerates
// android/ and the APK is rebuilt. OTA cannot deliver it. If a
// networkSecurityConfig is ever added to the manifest it overrides
// this attribute, so check the merged manifest when verifying.
const { withAndroidManifest } = require('@expo/config-plugins');

function withCleartextTraffic(config) {
  return withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    if (!application) {
      throw new Error('withCleartextTraffic: no <application> in AndroidManifest');
    }
    application.$['android:usesCleartextTraffic'] = 'true';
    return config;
  });
}

module.exports = withCleartextTraffic;
