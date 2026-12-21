// Writes brand/logo.svg and brand/icon.svg from the logo drawn in the app, so
// the launcher icon is always the same mark in the same colours.
//   node scripts/brand.mjs        (then: npx tauri icon ../../brand/icon.svg)
import { writeFileSync } from 'node:fs';
import { BRAND, logoSvg } from '../src/logo.ts';

const out = (name, svg) => writeFileSync(new URL(`../../../brand/${name}`, import.meta.url), svg + '\n');
out('logo.svg', logoSvg({ a: BRAND.ink, b: BRAND.art, margin: 0 }));
out('icon.svg', logoSvg({ a: BRAND.paper, b: BRAND.artOnDark, background: BRAND.night, margin: 12 }));
console.log('Wrote brand/logo.svg and brand/icon.svg');
