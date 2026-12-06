import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { EXPORT_FORMAT, EXPORT_VERSION } from '@/lib/gameBackupFormat';
import { loadCheckpoint, readRestoreInput, saveCheckpoint } from './restore-input';

let dir: string;
let backup: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hearthfire-restore-'));
  backup = join(dir, 'backup.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const game = { name: 'First', characters: [], createdAt: 0 };

it('rejects an array of games instead of treating its indices as game IDs', () => {
  writeFileSync(backup, JSON.stringify([game]));
  expect(() => readRestoreInput(backup)).toThrow(/keyed by game ID/);
});

it('reads a single-game export under its original ID', () => {
  writeFileSync(backup, JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, gameId: 'a', game }));
  expect(readRestoreInput(backup).games).toEqual({ a: game });
});

it('resumes the same backup but restores all games after the file is replaced', () => {
  const checkpoint = backup + '.restore-checkpoint.json';
  writeFileSync(backup, JSON.stringify({ a: game }));
  const first = readRestoreInput(backup);
  saveCheckpoint(checkpoint, first.digest, new Set(['a']));
  expect(loadCheckpoint(checkpoint, readRestoreInput(backup).digest)).toEqual(new Set(['a']));

  writeFileSync(backup, JSON.stringify({ a: { ...game, name: 'Replacement' } }));
  expect(loadCheckpoint(checkpoint, readRestoreInput(backup).digest)).toEqual(new Set());
});

it('reports an old checkpoint that cannot identify its backup', () => {
  const checkpoint = backup + '.restore-checkpoint.json';
  writeFileSync(checkpoint, JSON.stringify(['a']));
  expect(() => loadCheckpoint(checkpoint, 'digest')).toThrow(/Move it aside/);
});
