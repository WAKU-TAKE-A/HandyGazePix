import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const path = 'node_modules/onnxruntime-react-native/android/build.gradle';
if (existsSync(path)) {
  const before = readFileSync(path, 'utf8');
  const after = before.replace(
    'if (VersionNumber.parse(REACT_NATIVE_VERSION) < VersionNumber.parse("0.71")) {',
    'if (REACT_NATIVE_MINOR_VERSION < 71) {',
  );
  if (after !== before) writeFileSync(path, after);
}
