import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { photoFeatures } from '../matching.js';

export const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
// Start loading workspace data before parsing the stylesheet or full app module.
const startupScript = `(() => {
  let mode = 'demo';
  try {
    if (localStorage.getItem('campusclaim-mode') === 'live') mode = 'live';
  } catch {}
  const result = fetch('/api/dashboard?mode=' + mode, { signal: AbortSignal.timeout(8000) })
    .then((response) => response.ok ? response.json() : null)
    .catch(() => null);
  window.campusclaimStartup = { mode, result };
})();`;
const stylesheet = readFileSync(
  new URL('../public/styles.css', import.meta.url),
  'utf8',
);
const hash = (source) => createHash('sha256').update(source).digest('base64');
export const styleHash = hash(stylesheet);
export const scriptHash = hash(startupScript);
export const homePage = readFileSync(
  new URL('../public/index.html', import.meta.url),
  'utf8',
)
  .replace(
    '<!-- dashboard-startup -->',
    () => '<script>' + startupScript + '</script>',
  )
  .replace(
    /<link[^>]+data-inline[^>]*>/,
    () => '<style>' + stylesheet + '</style>',
  );
const sampleAssets = {
  backpack: new URL('../public/assets/backpack.webp', import.meta.url),
  'backpack-lost': new URL(
    '../public/assets/backpack-lost.webp',
    import.meta.url,
  ),
  'backpack-sports': new URL(
    '../public/assets/backpack-sports.webp',
    import.meta.url,
  ),
  'sample-keys': new URL('../public/assets/sample-keys.webp', import.meta.url),
  'sample-glasses': new URL(
    '../public/assets/sample-glasses.webp',
    import.meta.url,
  ),
};
const samplePhotos = {};
for (const [name, path] of Object.entries(sampleAssets)) {
  const bytes = readFileSync(path);
  samplePhotos[name] = { bytes, features: await photoFeatures(bytes) };
}
export function samplePhoto(name) {
  // The original fixture used a boolean reference to its only photo.
  return samplePhotos[name === true ? 'backpack' : name];
}
