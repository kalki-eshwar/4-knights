// Writes release.config.json, the extra Tauri settings for a CI build:
// When the update signing key is set up (HAS_UPDATE_KEY=true), the build also
// makes the signed update packages. (The version comes from set-version.mjs.)
import { writeFileSync } from 'node:fs';

const config = {};
if (process.env.HAS_UPDATE_KEY === 'true') config.bundle = { createUpdaterArtifacts: true };
writeFileSync('release.config.json', JSON.stringify(config));
console.log('release.config.json', JSON.stringify(config));
