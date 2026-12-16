// Validate a HandyGazePix package/job/system JSON file.
// Usage: npm run validate -- path/to/file.json
// Exit code 1 when there are errors. Warnings do not fail.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

execSync(
  'npx tsc src/core/*.ts --module commonjs --target es2022 --moduleResolution node --outDir .test-build --skipLibCheck',
  { stdio: 'inherit' },
);
const require = createRequire(import.meta.url);
const { validatePackage, validateJob, validateSystem } = require('../.test-build/validate.js');
const { defaultSystem } = require('../.test-build/defaults.js');

const file = process.argv[2];
if (!file) {
  console.error('usage: npm run validate -- <file.json>');
  process.exit(2);
}
const data = JSON.parse(readFileSync(file, 'utf8'));
let result;
if (data.format === 'handygazepix' || data.kind) {
  result = validatePackage(data, { system: defaultSystem(), jobs: [] });
} else if (Array.isArray(data.units)) {
  result = validateJob(data, { system: defaultSystem(), jobs: [] });
} else {
  result = validateSystem(data);
}
for (const e of result.errors) console.log(`ERROR   ${e.path}: ${e.message}`);
for (const w of result.warnings) console.log(`WARNING ${w.path}: ${w.message}`);
for (const n of result.needsReassign) console.log(`REASSIGN ${n.path}: ${n.message}`);
console.log(`errors=${result.errors.length} warnings=${result.warnings.length} needsReassign=${result.needsReassign.length}`);
process.exit(result.errors.length ? 1 : 0);
