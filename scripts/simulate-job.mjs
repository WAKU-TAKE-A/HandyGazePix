// Run a job JSON headlessly with a demo raster (no camera), to test a flow
// an AI agent generated before importing it into the app.
// Usage: node scripts/simulate-job.mjs path/to/job-or-package.json
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

execSync(
  'npx tsc src/core/*.ts --module commonjs --target es2022 --moduleResolution node --outDir .test-build --skipLibCheck',
  { stdio: 'inherit' },
);
const require = createRequire(import.meta.url);
const { ExecutionEngine } = require('../.test-build/engine.js');
const { defaultSystem } = require('../.test-build/defaults.js');
const { demoRaster } = require('../.test-build/image.js');
const { validateJob } = require('../.test-build/validate.js');

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/simulate-job.mjs <job-or-package.json>');
  process.exit(2);
}
const data = JSON.parse(readFileSync(file, 'utf8'));
const job = data.kind === 'job' ? data.payload : data;
const system = defaultSystem();
const validation = validateJob(job, { system, jobs: [job] });
for (const e of validation.errors) console.log(`ERROR   ${e.path}: ${e.message}`);
for (const w of validation.warnings) console.log(`WARNING ${w.path}: ${w.message}`);
if (validation.errors.length) process.exit(1);

const engine = new ExecutionEngine(system, [job], {
  capture: async () => ({
    id: 'frame-demo', sourceId: 'src-back', width: 320, height: 240,
    timestamp: new Date().toISOString(), orientation: 0, mirrored: false, raster: demoRaster(),
  }),
  wait: async () => 'pressed',
});
const result = await engine.run(job.id, true);
for (const u of result.units) {
  const scalars = Object.fromEntries(
    Object.entries(u.outputs).filter(([, v]) => v === null || ['number', 'string', 'boolean'].includes(typeof v)),
  );
  console.log(`${u.unitName}: ${u.judgement} ${JSON.stringify(scalars)}${u.error ? ` error=${u.error}` : ''}`);
}
console.log(`job judgement: ${result.judgement}`);
