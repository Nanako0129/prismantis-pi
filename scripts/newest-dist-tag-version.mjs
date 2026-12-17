// Resolve the newest pi-coding-agent version published to npm across every dist-tag.
// Usage: npm view @earendil-works/pi-coding-agent dist-tags --json --silent | node scripts/newest-dist-tag-version.mjs
// Prints "<tag> <version>" on success; exits 1 with a message on failure.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PLAIN_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;

export function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function pickNewestDistTagVersion(distTags) {
  if (distTags === null || typeof distTags !== 'object') throw new Error('dist-tags payload is not an object');
  const plain = Object.entries(distTags).filter(
    ([, version]) => typeof version === 'string' && PLAIN_VERSION.test(version),
  );
  if (plain.length === 0) throw new Error('no dist-tag carries a plain x.y.z version');
  const sorted = [...plain].sort(([, a], [, b]) => compareVersions(a, b));
  const [tag, version] = sorted[sorted.length - 1];
  return { tag, version };
}

function main() {
  let raw;
  try {
    raw = readFileSync(0, 'utf8');
  } catch (error) {
    console.error(`could not read dist-tags from stdin: ${error.message}`);
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.error(`dist-tags payload is not valid JSON: ${error.message}`);
    process.exit(1);
  }
  try {
    const { tag, version } = pickNewestDistTagVersion(parsed);
    console.log(`${tag} ${version}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
