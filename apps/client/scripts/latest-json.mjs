// Makes latest.json, the file the app's updater reads, from the signed update
// packages in a folder of release assets:
//   node latest-json.mjs <assets folder> <tag> <owner/repo> [notes file]
// Prints nothing and writes nothing when no signed packages are there (the
// update key is not set up), so releases still work without it.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, tag, repo, notesFile] = process.argv.slice(2);
if (!existsSync(dir)) {
  // No build job left anything (they failed or were skipped): the publish
  // step says so; this is not the place to fail.
  console.log(`No ${dir} folder: no builds to make latest.json from.`);
  process.exit(0);
}
const files = readdirSync(dir, { recursive: true }).map(String);
const base = (f) => f.split('/').pop();

// GitHub turns spaces in asset names into dots.
const url = (f) => `https://github.com/${repo}/releases/download/${tag}/${base(f).replace(/ /g, '.')}`;
const signature = (f) => readFileSync(join(dir, `${f}.sig`), 'utf8').trim();

// The package each platform updates from.
const WANTED = [
  [['darwin-aarch64', 'darwin-x86_64'], (f) => f.endsWith('.app.tar.gz')],
  [['windows-x86_64'], (f) => f.endsWith('-setup.exe')],
  [['linux-x86_64'], (f) => f.endsWith('.AppImage')],
];

const platforms = {};
for (const [names, match] of WANTED) {
  const f = files.find((x) => match(base(x)) && files.includes(`${x}.sig`));
  if (f) for (const name of names) platforms[name] = { signature: signature(f), url: url(f) };
}
if (Object.keys(platforms).length === 0) {
  console.log('No signed update packages; latest.json not written.');
  process.exit(0);
}
const notes = notesFile ? readFileSync(notesFile, 'utf8').trim() : '';
writeFileSync(
  join(dir, 'latest.json'),
  JSON.stringify({ version: tag.replace(/^v/, ''), notes, pub_date: new Date().toISOString(), platforms }, null, 2),
);
console.log('latest.json for', Object.keys(platforms).join(', '));
