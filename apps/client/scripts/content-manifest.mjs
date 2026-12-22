// Builds content.json from content/packs.json:
//   node content-manifest.mjs <packs.json> <files folder> <release url> <out folder> [more packs.json …]
// Files given as `path` are copied to the output folder (the workflow uploads
// them to the release); files given as `url` are downloaded to be hashed.
// Every file gets its sha256 and size filled in.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync, createReadStream, createWriteStream } from 'node:fs';
import { join, basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const [packsFile, filesDir, releaseUrl, out, ...more] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const KINDS = ['games', 'database', 'book', 'engine', 'puzzles'];
const PLATFORMS = ['darwin-aarch64', 'darwin-x86_64', 'windows-x86_64', 'windows-aarch64', 'linux-x86_64', 'linux-aarch64'];
const SAFE = /^[A-Za-z0-9._ -]{1,100}$/;

async function hash(path) {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

async function fetchTo(url, path) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(path));
}

const source = [packsFile, ...more].flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).packs);
const packs = [];
for (const p of source) {
  if (packs.some((x) => x.id === p.id)) throw new Error(`Pack ${p.id} is there twice.`);
  if (!SAFE.test(p.id) || !SAFE.test(p.version)) throw new Error(`Pack ${p.id}: id and version may use letters, digits, . _ - and space only.`);
  if (!KINDS.includes(p.kind)) throw new Error(`Pack ${p.id}: kind must be one of ${KINDS.join(', ')}.`);
  if (!p.files?.length) throw new Error(`Pack ${p.id}: no files.`);
  const files = [];
  for (const f of p.files) {
    if (f.platform && !PLATFORMS.includes(f.platform)) throw new Error(`Pack ${p.id}: unknown platform ${f.platform}.`);
    if (p.kind === 'engine' && !f.platform) throw new Error(`Pack ${p.id}: an engine needs a platform for each file.`);
    const name = f.name ?? basename(f.path ?? new URL(f.url).pathname);
    if (!SAFE.test(name) || name === '.' || name === '..') throw new Error(`Pack ${p.id}: file name ${name} is not allowed.`);
    // Files of different packs may share a name; the release holds them under a unique one.
    const asset = f.path ? `${p.id}-${p.version}-${f.platform ?? 'all'}-${name}`.replace(/ /g, '.') : null;
    const local = join(out, asset ?? `download-${files.length}-${name}`);
    let url = f.url;
    if (f.path) {
      copyFileSync(join(filesDir, f.path), local);
      url = `${releaseUrl}/${asset}`;
    } else {
      if (!url?.startsWith('https://')) throw new Error(`Pack ${p.id}: ${name} needs an https url or a path.`);
      await fetchTo(url, local);
    }
    files.push({ ...(f.platform ? { platform: f.platform } : {}), name, url, sha256: await hash(local), size: statSync(local).size });
    if (!f.path) (await import('node:fs')).rmSync(local);
  }
  if (p.database !== undefined && !(['games', 'database'].includes(p.kind) && SAFE.test(p.database))) throw new Error(`Pack ${p.id}: database is only for games and database packs and must be a short name.`);
  if ((p.kind === 'puzzles') !== Number.isInteger(p.puzzles) || p.puzzles < 1) throw new Error(`Pack ${p.id}: puzzles is how many a puzzles pack has, and only for those.`);
  packs.push({ id: p.id, name: p.name, description: p.description ?? '', kind: p.kind, ...(p.database ? { database: p.database } : {}), version: p.version, ...(p.puzzles ? { puzzles: p.puzzles } : {}), files });
}
writeFileSync(join(out, 'content.json'), JSON.stringify({ format: 1, packs }, null, 2));
console.log(`content.json: ${packs.length} pack(s)`);
