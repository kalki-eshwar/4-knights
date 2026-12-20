// Writes release.config.json, the extra Tauri settings for a CI build:
//  - on a v* tag, the app's version becomes the tag's (the updater compares it
//    with the newest release, so a build that kept 0.1.0 would "update" for ever);
//  - when the update signing key is set up (HAS_UPDATE_KEY=true), the build also
//    makes the signed update packages.
import { writeFileSync } from 'node:fs';

const config = {};
const tag = process.env.GITHUB_REF_NAME ?? '';
if (process.env.GITHUB_REF_TYPE === 'tag' && /^v\d+\.\d+\.\d+/.test(tag)) config.version = tag.slice(1);
if (process.env.HAS_UPDATE_KEY === 'true') config.bundle = { createUpdaterArtifacts: true };
writeFileSync('release.config.json', JSON.stringify(config));
console.log('release.config.json', JSON.stringify(config));
