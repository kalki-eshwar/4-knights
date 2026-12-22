// Names the ready-made puzzle sets for the list of content:
//   node puzzle-packs.mjs <folder of `sq puzzle-sets`, packed> <release url> <version>
// Renames each <set>.csv.zst after its version and writes puzzles.json, which
// the Content workflow adds to content/packs.json.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, releaseUrl, version] = process.argv.slice(2);
const packs = JSON.parse(readFileSync(join(dir, 'sets.json'), 'utf8')).map(({ file, puzzles }) => {
  const id = file.replace(/\.csv$/, '');
  const name = `${id}-${version}.csv.zst`;
  renameSync(join(dir, `${file}.zst`), join(dir, name));
  return {
    id,
    name: `${puzzles.toLocaleString('en')} puzzles`,
    description: 'From the free collection of lichess.org (CC0).',
    kind: 'puzzles',
    version,
    puzzles,
    files: [{ name, url: `${releaseUrl}/${name}` }],
  };
});
writeFileSync(join(dir, 'puzzles.json'), JSON.stringify({ packs }, null, 2));
console.log(packs.map((p) => p.name).join('\n'));
