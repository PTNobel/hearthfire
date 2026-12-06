import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { EXPORT_FORMAT, EXPORT_VERSION } from '@/lib/gameBackupFormat';
import { isPlainObject } from '@/lib/typeGuards';

export const readRestoreInput = (path: string) => {
  const bytes = readFileSync(path);
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  if (!isPlainObject(parsed)) throw new Error('Expected a backup keyed by game ID or a single-game export.');

  const digest = createHash('sha256').update(bytes).digest('hex');
  if (parsed.format !== EXPORT_FORMAT) return { games: parsed, digest };

  const { version, gameId, game } = parsed;
  if (typeof version !== 'number') throw new Error('Export file is missing its version number.');
  if (version > EXPORT_VERSION) throw new Error(`Unsupported export version ${version}. Update the repo and try again.`);
  if (typeof gameId !== 'string' || !gameId) throw new Error('Export file has no gameId.');
  if (!isPlainObject(game)) throw new Error('Export file has no game data in it.');

  console.log(`Detected single-game export (format v${version}) for "${gameId}", taken ${parsed.exportedAt ?? 'unknown'}.\n`);
  return { games: { [gameId]: game }, digest };
};

export const loadCheckpoint = (path: string, digest: string): Set<string> => {
  if (!existsSync(path)) return new Set();
  const saved: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isPlainObject(saved) || typeof saved.digest !== 'string' || !Array.isArray(saved.done) ||
      !saved.done.every((id): id is string => typeof id === 'string')) {
    throw new Error(`Cannot verify restore checkpoint ${path}. Move it aside to restart from the beginning.`);
  }
  if (saved.digest !== digest) {
    console.log('Backup contents changed since the interrupted restore. Restoring all games.');
    return new Set();
  }
  return new Set(saved.done);
};

export const saveCheckpoint = (path: string, digest: string, done: Set<string>) => {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify({ digest, done: [...done] }));
  renameSync(temp, path);
};
