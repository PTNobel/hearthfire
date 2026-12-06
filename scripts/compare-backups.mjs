import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

function readBackup(path) {
  const games = JSON.parse(readFileSync(path, 'utf8'));
  if (!games || typeof games !== 'object' || Array.isArray(games) ||
      Object.values(games).some((game) => !game || typeof game !== 'object' || Array.isArray(game))) {
    throw new Error('Expected an administrative backup keyed by game ID.');
  }
  return games;
}

if (process.argv.length !== 4) {
  console.error('Usage: npm run compare-backups -- before.json after.json');
  process.exitCode = 2;
} else {
  try {
    const [before, after] = process.argv.slice(2).map(readBackup);
    const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
    let changed = 0;
    for (const id of [...ids].sort()) {
      if (isDeepStrictEqual(before[id], after[id])) continue;
      const change = !Object.hasOwn(before, id) ? 'Added' : !Object.hasOwn(after, id) ? 'Removed' : 'Changed';
      console.log(`${change}: ${id}`);
      changed++;
    }
    console.log(`${ids.size - changed} unchanged, ${changed} different.`);
    process.exitCode = changed ? 1 : 0;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
