import { initializeApp, cert, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'node:crypto';
import { restoreProblem } from '@/lib/restoreValidation';
import { loadCheckpoint, readRestoreInput, saveCheckpoint } from './restore-input';

const serviceKeyPath = path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS ?? '');
if (!serviceKeyPath || !fs.existsSync(serviceKeyPath)) {
  console.error('Set GOOGLE_APPLICATION_CREDENTIALS to the path of your Firebase service account JSON.');
  process.exit(1);
}

const backupFile = process.argv.find((a) => a.endsWith('.json'));
if (!backupFile) {
  console.error('Usage: npm run restore -- ./firestore-backup-<timestamp>.json');
  process.exit(1);
}

const backupPath = path.resolve(backupFile);
if (!fs.existsSync(backupPath)) {
  console.error(`File not found: ${backupPath}`);
  process.exit(1);
}

const serviceAccount = JSON.parse(fs.readFileSync(serviceKeyPath, 'utf8')) as ServiceAccount;
initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

const WRITE = process.argv.includes('--write');

const checkpointPath = `${backupPath}.restore-checkpoint.json`;

const restore = async () => {
  console.log(`Mode: ${WRITE ? 'WRITE' : 'DRY RUN (pass --write to commit)'}`);
  console.log(`Backup file: ${backupPath}\n`);

  const { games: data, digest } = readRestoreInput(backupPath);
  const ids = Object.keys(data);
  for (const id of ids) {
    const problem = restoreProblem(data[id]);
    if (problem) throw new Error(`Cannot restore ${id}: ${problem}`);
  }
  console.log(`Found ${ids.length} documents in backup.\n`);

  const done = WRITE ? loadCheckpoint(checkpointPath, digest) : new Set<string>();
  if (WRITE && done.size > 0) {
    console.log(`Resuming: ${done.size} doc(s) already restored in a prior run will be skipped.\n`);
  }
  // Only the docs we haven't already overwritten still hold their original live
  // state worth snapshotting; resumed ids already hold restored data.
  const pending = ids.filter((id) => !done.has(id));

  // Before overwriting anything, snapshot the current live state of exactly the
  // docs we're about to clobber. A stale or partial backup file would otherwise
  // replace live data with no undo path.
  if (WRITE) {
    const safety: Record<string, unknown> = {};
    for (const id of pending) {
      const snap = await db.collection('games').doc(id).get();
      if (snap.exists) safety[id] = snap.data();
    }
    const safetyPath = path.resolve(`./firestore-pre-restore-${Date.now()}.json`);
    fs.writeFileSync(safetyPath, JSON.stringify(safety, null, 2));
    console.log(`Safety snapshot of ${Object.keys(safety).length} live documents written to ${safetyPath}\n`);
  }

  let restored = 0;
  for (const id of ids) {
    if (WRITE) {
      if (done.has(id)) {
        console.log(`  already restored (checkpoint) — skipping: ${id}`);
        continue;
      }
      const ref = db.collection('games').doc(id);
      const generation = randomUUID();
      await db.runTransaction(async (tx) => {
        const previous = (await tx.get(ref)).data();
        tx.set(ref, {
          ...(data[id] as Record<string, unknown>),
          notesLocks: {},
          sync: { protocol: 2, generation, revision: (Number(previous?.sync?.revision) || 0) + 1 },
        });
      });
      done.add(id);
      saveCheckpoint(checkpointPath, digest, done);
      restored++;
      console.log(`  restored: ${id}`);
    } else {
      console.log(`  (dry run) would restore: ${id}`);
    }
  }

  // Clean run — drop the checkpoint so a later restore of this file starts fresh.
  if (WRITE) fs.rmSync(checkpointPath, { force: true });

  console.log(`\nDone. ${WRITE ? `${restored} documents restored` : `${ids.length} documents would be restored`}.`);
};

restore().catch((err) => {
  console.error('Restore failed:', err);
  process.exit(1);
});
