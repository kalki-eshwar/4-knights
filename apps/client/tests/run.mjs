// `npm run test:unit`: compiles the unit tests (and the modules they
// import) with the project's tsc into a temporary folder, as CommonJS so
// the sources' extension-less imports resolve, and runs them with Node's
// built-in test runner. Nothing is written into the project.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const client = dirname(here);
const out = mkdtempSync(join(tmpdir(), 'sq-client-unit-'));
let status = 1;
try {
  const tsc = join(client, 'node_modules', 'typescript', 'bin', 'tsc');
  const built = spawnSync(process.execPath, [tsc, '-p', join(here, 'tsconfig.json'), '--outDir', out], {
    stdio: 'inherit',
  });
  if (built.status === 0) {
    writeFileSync(join(out, 'package.json'), '{ "type": "commonjs" }\n');
    const files = readdirSync(join(out, 'tests'))
      .filter((f) => f.endsWith('.test.js'))
      .sort()
      .map((f) => join(out, 'tests', f));
    const ran = spawnSync(process.execPath, ['--test', ...files], {
      stdio: 'inherit',
      // The compiled modules live outside the project; let them find its
      // packages (React, for the guard hooks next to the pure helpers).
      env: { ...process.env, NODE_PATH: join(client, 'node_modules') },
    });
    status = ran.status ?? 1;
  } else {
    status = built.status ?? 1;
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
process.exit(status);
