// onnxruntime-react-native ships a unimodule.json, which makes Expo
// autolinking treat it as an Expo module and skip registering its React
// Native package. NativeModules.Onnxruntime is then null and the first
// import throws "Cannot read property 'install' of null".
// Register OnnxruntimePackage manually in MainApplication.
const { withMainApplication } = require('@expo/config-plugins');

const IMPORT_LINE = 'import ai.onnxruntime.reactnative.OnnxruntimePackage';
const ADD_LINE = 'add(OnnxruntimePackage())';

function withOnnxruntimePackage(config) {
  return withMainApplication(config, (config) => {
    let contents = config.modResults.contents;
    if (!contents.includes(IMPORT_LINE)) {
      contents = contents.replace(/^(package .+\n)/, `$1\n${IMPORT_LINE}\n`);
    }
    if (!contents.includes(ADD_LINE)) {
      // Expo template: PackageList(this).packages.apply { ... }
      const anchor = /PackageList\(this\)\.packages\.apply\s*\{/;
      if (!anchor.test(contents)) {
        throw new Error('withOnnxruntimePackage: PackageList anchor not found in MainApplication');
      }
      contents = contents.replace(anchor, (m) => `${m}\n              ${ADD_LINE}`);
    }
    config.modResults.contents = contents;
    return config;
  });
}

module.exports = withOnnxruntimePackage;
