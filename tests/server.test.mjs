// Run from the repo root:  node tests/server.test.mjs
//
// Every server-side suite (tests/server-*.test.mjs): the Netlify functions
// and their shared libraries, run with fetch stubbed — no network, no
// database. Each suite runs in its own process, because several replace
// globalThis.fetch and process.env and all of them end with process.exit.

import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const suites = readdirSync(here)
  .filter((f) => /^server-.+\.test\.mjs$/.test(f))
  .sort();

const failed = [];
for (const f of suites) {
  console.log('\n=== ' + f + ' ===');
  const r = spawnSync(process.execPath, [join(here, f)], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) failed.push(f);
}

console.log('\n' + suites.length + ' server suites, ' +
  (failed.length ? failed.length + ' failed: ' + failed.join(', ') : 'all passed'));
process.exit(failed.length ? 1 : 0);
