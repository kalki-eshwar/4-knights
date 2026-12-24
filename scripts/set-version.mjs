// Writes a release version into every file that carries one, so the app, the
// installers and the store builds all say what the tag says:
//   node scripts/set-version.mjs 0.6.1      (a leading "v" is fine)
// The release workflow runs it first on every tag build. Run it too when you
// write the notes for a new release, so that builds made elsewhere say the same.

import { readFileSync, writeFileSync } from 'node:fs';

const version = (process.argv[2] ?? '').replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node scripts/set-version.mjs 1.2.3');
  process.exit(1);
}

function edit(file, change) {
  const before = readFileSync(file, 'utf8');
  const after = change(before);
  if (after === before && !before.includes(version)) throw new Error(`${file}: no version found to change`);
  writeFileSync(file, after);
  console.log(`${file} -> ${version}`);
}

edit('Cargo.toml', (t) => t.replace(/(\[workspace\.package\][^[]*?\nversion = ")[^"]+(")/, `$1${version}$2`));
edit('apps/client/package.json', (t) => t.replace(/("version": ")[^"]+(")/, `$1${version}$2`));
edit('apps/client/package-lock.json', (t) => {
  // The first two "version" entries are the package itself, at the top and in packages[""].
  let n = 0;
  return t.replace(/("version": ")[^"]+(")/g, (m, a, b) => (n++ < 2 ? `${a}${version}${b}` : m));
});
edit('apps/client/src-tauri/tauri.conf.json', (t) => t.replace(/("version": ")[^"]+(")/, `$1${version}$2`));
edit('apps/client/src-tauri/gen/apple/project.yml', (t) =>
  t.replace(/(CFBundleShortVersionString: )\S+/, `$1${version}`).replace(/(CFBundleVersion: ")[^"]+(")/, `$1${version}$2`),
);
