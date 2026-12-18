import { doc, onSnapshot, runTransaction, type Transaction, type DocumentReference } from 'firebase/firestore';
import { db } from './firebase';
import { GAMES_COLLECTION, INVALID_WRITE_MESSAGE } from './constants';
import { BURN_BRIGHTLY_COST, requireBurnBrightly } from './burnBrightly';
import { generateId } from './id';
import { parseGameSession, ROLL_LOG_CAP, withImprovementIds } from './gameParsing';
import { isPlainObject } from './typeGuards';
import { NOTES_CLIENT_ID, NOTES_STALE_MS } from './sharedNotes';
import { applyChanges, composeChanges, EditConflict, pathsOverlap, readPath, sameValue, type FieldChange } from './syncChanges';
import { changeQueue, emptyQueue, type DraftEdit, type DraftQueue } from './syncStorage';
import type { GameSession } from '@/types';

export const SYNC_PROTOCOL = 2;
type RawGame = Record<string, unknown>;
const SEND_DELAY = 750;

// Store only known codes. SDK messages can contain the private game path.
const TRANSIENT = new Set(['unavailable', 'deadline-exceeded', 'aborted', 'unknown',
  'cancelled', 'internal', 'resource-exhausted']);
const KNOWN_CODES = new Set([...TRANSIENT, 'invalid-argument', 'not-found', 'already-exists',
  'permission-denied', 'failed-precondition', 'out-of-range', 'unimplemented', 'data-loss', 'unauthenticated']);

const syncErrorCode = (error: unknown): string =>
  isPlainObject(error) && typeof error.code === 'string' && KNOWN_CODES.has(error.code)
    ? error.code : 'unclassified';

// Each user action must remain independently reviewable. Coalesce repeated
// typing, notes releases, and mode changes to the same roll only.
const sameTarget = (a: DraftEdit, b: DraftEdit): boolean => {
  if (a.notesKey) return a.notesKey === b.notesKey;
  const path = a.changes[0]?.path;
  if (!path) return false;
  if (path[0] === 'diceRolls' && typeof path[1] === 'object') {
    return [...a.changes, ...b.changes].every((c) => sameValue(c.path.slice(0, 2), path.slice(0, 2)));
  }
  return a.changes.length === 1 && b.changes.length === 1 && sameValue(path, b.changes[0].path);
};

// A review decision applies to an entire batch. Separate independent rolls
// before freezing a batch, keeping mode changes with their original roll.
// Deterministic IDs also let us preview older mixed conflicts without writing.
const splitRolls = (edit: DraftEdit): DraftEdit[] => {
  if (edit.notesKey || edit.deltas || edit.order || edit.restore || edit.changes.length < 2) return [edit];
  const others: FieldChange[] = [];
  const rolls = new Map<string, FieldChange[]>();
  for (const change of edit.changes) {
    const [field, entity] = change.path;
    if (field !== 'diceRolls' || typeof entity !== 'object') {
      others.push(change);
      continue;
    }
    const group = rolls.get(entity.id) ?? [];
    group.push(change);
    rolls.set(entity.id, group);
  }
  if (!rolls.size || (!others.length && rolls.size === 1)) return [edit];
  const parts = others.length ? [{ ...edit, changes: others }] : [];
  for (const changes of rolls.values()) {
    parts.push({ ...edit, id: `${edit.id}-roll-${parts.length}`, label: 'Dice roll', changes });
  }
  return parts;
};

// A definitive rejection never committed. A correction from the same editor
// may replace it, using a fresh receipt and the original shared baseline.
const recoverRejected = (queue: DraftQueue): DraftQueue => {
  const failed = queue.conflict;
  if (!failed?.rejected || failed.changes.length !== 1 || failed.order || failed.deltas || failed.restore) return queue;
  const change = failed.changes[0];
  if (typeof change.path[change.path.length - 1] !== 'string') return queue;
  const index = queue.pending.findIndex((edit) => edit.restore || edit.changes.some((c) => pathsOverlap(change.path, c.path)));
  const correction = queue.pending[index];
  if (!correction || correction.writer !== failed.writer || correction.generation !== failed.generation
    || correction.order || correction.deltas || correction.restore || correction.waitForReview
    || correction.changes.length !== 1 || !sameValue(correction.changes[0].path, change.path)
    || !sameValue(correction.changes[0].before, change.after) || sameValue(correction.changes[0].after, change.after)) return queue;
  const pending = [...queue.pending];
  pending[index] = { ...correction, changes: [{ ...correction.changes[0], before: change.before }] };
  return { ...queue, conflict: undefined, error: undefined, pending };
};

// Only independent rolls may pass an unresolved review. Preserve the order
// of changes to each roll and never cross a restore or a character creation.
const nextPending = (queue: DraftQueue): number => {
  if (!queue.conflict) return queue.error || !queue.pending.length ? -1 : 0;
  const blocked = new Set<string>();
  const characters = new Set<string>();
  for (const edit of [queue.conflict, ...queue.pending]) {
    if (edit.restore) break;
    const first = edit.changes[0];
    const id = first?.path[1];
    if (edit !== queue.conflict && !edit.waitForReview && !edit.deltas && !edit.order && !edit.notesKey
      && first?.path[0] === 'diceRolls' && typeof id === 'object' && !blocked.has(id.id)
      && edit.changes.every((c) => c.path[0] === 'diceRolls' && sameValue(c.path[1], id))
      && !(isPlainObject(first.after) && characters.has(String(first.after.characterId)))) {
      return queue.pending.indexOf(edit);
    }
    for (const { path } of edit.changes) {
      if (typeof path[1] !== 'object') continue;
      if (path[0] === 'diceRolls') blocked.add(path[1].id);
      if (path[0] === 'characters' && path.length === 2) characters.add(path[1].id);
    }
  }
  return -1;
};

const canSend = (queue: DraftQueue) => queue.sending
  ? queue.conflict ? !queue.retryable : !queue.error
  : nextPending(queue) >= 0;

// Old clients could leave a separate conflicted batch for every keystroke.
// Preview the latest whole-document notes from that writer without changing
// storage. Only an explicit review decision removes the intermediate drafts.
export const conflictReview = (queue: DraftQueue): Pick<DraftQueue, 'conflict' | 'pending'> => {
  const first = queue.conflict;
  const notesOnly = (edit: DraftEdit) => !!first?.notesKey && edit.notesKey === first.notesKey
    && !edit.deltas && !edit.order && !edit.restore
    && edit.changes.every((change) => sameValue(change.path, ['notes', first.notesKey]));
  if (!first) return { conflict: first, pending: queue.pending };
  if (!notesOnly(first)) {
    const [conflict, ...rolls] = splitRolls(first);
    return { conflict, pending: rolls.length ? [...rolls, ...queue.pending] : queue.pending };
  }
  let conflict = first;
  const pending: DraftEdit[] = [];
  let blocked = false;
  for (const edit of queue.pending) {
    if (!blocked && notesOnly(edit) && edit.writer === first.writer && edit.generation === first.generation) {
      const latest = edit.changes[edit.changes.length - 1];
      conflict = { ...conflict, changes: latest ? [{ ...latest, before: first.changes[0]?.before }] : conflict.changes };
    } else {
      pending.push(edit);
      // Never combine across another writer's notes or a whole-game restore.
      if (edit.restore || edit.changes.some((change) => change.path[0] === 'notes'
        && (change.path.length === 1 || change.path[1] === first.notesKey))) blocked = true;
    }
  }
  return { conflict, pending };
};

export const gameGeneration = (raw: RawGame): string => isPlainObject(raw.sync) && typeof raw.sync.generation === 'string'
  ? raw.sync.generation : `legacy:${String(raw.createdAt ?? 0)}`;
export const nextSyncMetadata = (raw: RawGame, generation = gameGeneration(raw)) => ({
  protocol: SYNC_PROTOCOL, generation,
  revision: (isPlainObject(raw.sync) && typeof raw.sync.revision === 'number' ? raw.sync.revision : 0) + 1,
  ...(isPlainObject(raw.sync) && typeof raw.sync.lastWrite === 'string' ? { lastWrite: raw.sync.lastWrite } : {}),
});

// A revision rule can reject a racing commit before Firestore reports its
// stale document precondition. The SDK does not retry permission-denied. Only
// retry it after an authorized server read proves that the revision advanced.
const runGameTransaction = async <T>(ref: DocumentReference, apply: (tx: Transaction, observed: (raw: RawGame) => void) => Promise<T>): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    let revision: number | undefined;
    try {
      return await runTransaction(db, (tx) => apply(tx, (raw) => { revision = nextSyncMetadata(raw).revision - 1; }));
    } catch (error) {
      if (!isPlainObject(error) || error.code !== 'permission-denied' || revision === undefined) throw error;
      // A snapshot listener can still hold the revision from before the racing commit.
      const fresh = await runTransaction(db, (tx) => tx.get(ref));
      if (!fresh.exists() || nextSyncMetadata(fresh.data()).revision - 1 <= revision) throw error;
      if (attempt >= 4) throw Object.assign(new Error('Game changed repeatedly. Retry shortly.'), { code: 'aborted' });
    }
  }
};

export interface GameSyncSnapshot {
  raw: RawGame | null;
  game: GameSession | null;
  loading: boolean;
  error: string | null;
  queue: DraftQueue;
  localWrites: number;
  storageError: string | null;
  syncing: boolean;
}

// Validate the resulting document in the same transaction as the write.
// Existing broken links should not block unrelated edits or unlinking.
export const assignmentError = (next: unknown, changes: FieldChange[], previous: unknown): string | undefined => {
  for (const { path, after } of changes) {
    if (path[0] === 'diceRolls' && typeof path[1] === 'object') {
      const roll = readPath(previous, path.slice(0, 2));
      const updated = readPath(next, path.slice(0, 2));
      if (isPlainObject(roll) && roll.burned) {
        if (!isPlainObject(updated) || !updated.burned || updated.mod !== roll.mod) {
          return 'XP was already spent on this roll. Keep the shared result.';
        }
        if (Array.isArray(updated.dice) && typeof updated.mod === 'number') {
          const sum = updated.dice.reduce((n: number, die: number, i: number) => i === updated.dropped ? n : n + die, updated.mod);
          if (updated.total !== sum) return 'This roll changed after spending XP. Keep the shared result.';
        }
      }
    }
    if (path[0] !== 'characters' || typeof path[1] !== 'object') continue;
    if (path.length === 2 && isPlainObject(after)) {
      const characters = readPath(next, ['characters']);
      if (Array.isArray(characters) && characters.some((c) => c.id !== after.id && c.playbook === after.playbook)) {
        return 'Another character already uses this playbook.';
      }
    }
    if (path[3] === 'inserts' && Array.isArray(after) && !after.includes('Followers')) {
      const oldTabs = readPath(previous, path);
      const followers = readPath(next, [...path.slice(0, 3), 'playbookFeatures', 'followers']);
      if (Array.isArray(oldTabs) && oldTabs.includes('Followers') && Array.isArray(followers) && followers.length) {
        return 'The followers changed. Review them before removing this tab.';
      }
    }
    const entries = readPath(next, path.slice(0, 5));
    let npcId: unknown;
    if (path[4] === 'crewNpcLinks' && path.length === 6) {
      npcId = after;
      if (typeof npcId === 'string' && isPlainObject(entries)
        && Object.values(entries).filter((id) => id === npcId).length > 1) {
        return 'This NPC is already linked to another crew member.';
      }
    } else if (path[4] === 'followers' && typeof path[5] === 'object') {
      if (path.length === 6 && isPlainObject(after) && !readPath(previous, path)) {
        const tabs = readPath(next, [...path.slice(0, 3), 'inserts']);
        if (!Array.isArray(tabs) || !tabs.includes('Followers')) return 'The Followers tab was removed.';
      }
      npcId = path[6] === 'npcId' ? after : path.length === 6 && isPlainObject(after) ? after.npcId : undefined;
      if (typeof npcId === 'string' && Array.isArray(entries)
        && entries.filter((f) => f.npcId === npcId).length > 1) {
        return 'This NPC is already linked to another follower.';
      }
    }
    if (typeof npcId === 'string' && !['residents', 'neighbors'].some((section) =>
      readPath(next, ['steading', section, { id: npcId }]))) {
      return 'This Steading NPC no longer exists.';
    }
  }
  return undefined;
};

// A delayed receipt must not roll back a newer payment or restore from another tab.
const cacheCommit = (queue: DraftQueue, committed: RawGame | null): DraftQueue =>
  committed && queue.cachedGame && nextSyncMetadata(queue.cachedGame).revision >= nextSyncMetadata(committed).revision
    ? queue : { ...queue, cachedGame: committed };

const characterIds = (raw: RawGame): string[] => Array.isArray(raw.characters) ? raw.characters.map((c) => c.id) : [];

const projectEdit = (raw: RawGame, edit: DraftEdit, check = false): RawGame => {
  if (check && gameGeneration(raw) !== edit.generation) throw new EditConflict('This game was restored. Review your earlier draft.');
  if (edit.restore) {
    if (check && (nextSyncMetadata(raw).revision - 1) !== edit.restoreRevision) throw new EditConflict('The game changed while the restore was being prepared. Review the latest game before restoring again.');
    return { ...edit.restore, notesLocks: {}, sync: nextSyncMetadata(raw, edit.id) };
  }
  const base = edit.changes.some(({ path }) => path[0] === 'steading' && path[1] === 'gmImprovements')
    ? withImprovementIds(raw) : raw;
  // A consequence and its stat adjustment are one action. Two clients may
  // submit the same transition with different receipt IDs.
  if (edit.deltas && edit.changes.length) {
    const marks = edit.changes.filter(({ path }) => path[3] === 'arcanaMajor' && path[5] === 'consequencesMarked');
    if (!marks.length || marks.every(({ path, after }) => sameValue(readPath(base, path), after))) return raw;
    if (marks.some(({ path, before }) => !sameValue(readPath(base, path), before))) {
      if (check) throw new EditConflict('This consequence changed on another screen.');
      return raw;
    }
  }
  let changes = edit.changes;
  if (edit.paidMode) {
    const { id, total, band } = edit.paidMode;
    const path = ['diceRolls', { id }];
    const shared = readPath(base, path);
    if (isPlainObject(shared) && shared.burned) {
      // Mode changes use the same dice and modifier. A payment can arrive
      // between rolling and changing mode, even when both totals happen to match.
      changes = changes.filter((c) => c.path[2] !== 'total' && c.path[2] !== 'band');
      changes.push({ path: [...path, 'total'], before: shared.total, after: total },
        { path: [...path, 'band'], before: shared.band, after: band });
    }
  }
  let next = applyChanges(base, changes, check);
  const error = assignmentError(next, edit.changes, raw);
  if (error) {
    if (check) throw new EditConflict(error);
    return raw;
  }
  if (edit.deltas) {
    const { characterId, values } = edit.deltas;
    if (!Array.isArray(next.characters) || !next.characters.some((c) => c.id === characterId)) {
      if (check) throw new EditConflict('This character was deleted.');
      return next;
    }
    next = { ...next, characters: next.characters.map((c) => {
      if (c.id !== characterId) return c;
      const data = { ...c.data };
      for (const [field, delta] of Object.entries(values)) data[field] = String((Number(data[field]) || 0) + delta);
      return { ...c, data };
    }) };
  }
  if (edit.order && Array.isArray(next.characters)) {
    // Compare only surviving members of the original roster. Concurrent
    // additions and removals can still merge with a drag.
    if (check && edit.orderBefore) {
      const current = characterIds(next);
      const common = new Set(edit.orderBefore.filter((id) => current.includes(id) && edit.order?.includes(id)));
      const shared = current.filter((id) => common.has(id));
      if (!sameValue(shared, edit.orderBefore.filter((id) => common.has(id)))
        && !sameValue(shared, edit.order.filter((id) => common.has(id)))) {
        throw new EditConflict('The character order changed on another screen.');
      }
    }
    const byId = new Map(next.characters.map((c) => [c.id, c]));
    const requested = new Set(edit.order);
    next = { ...next, characters: [
      ...edit.order.flatMap((id) => byId.has(id) ? [byId.get(id)] : []),
      ...next.characters.filter((c) => !requested.has(c.id)),
    ] };
  }
  return next;
};

export class GameSync {
  private remote: RawGame | null = null;
  private remoteFromCache = true;
  private unpersistedCommit?: RawGame;
  private cacheWarning = '';
  private queue: DraftQueue;
  private listeners = new Set<() => void>();
  private unsubscribe?: () => void;
  private channel?: BroadcastChannel;
  private timer?: ReturnType<typeof setTimeout>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryCount = 0;
  private running = false;
  private sendingPromise?: Promise<void>;
  private hydrated = false;
  private loadedRemote = false;
  private ready: Promise<void> = Promise.resolve();
  private holds = new Map<string, string>();
  private claims = new Map<string, string>();
  private observedLocks = new Map<string, { lock: unknown; since: number }>();

  // Compare unchanged heartbeats using elapsed time on this device. A fresh
  // observer waits one lease interval, regardless of the writer's wall clock.
  private lockActive = (key: string, lock: unknown): boolean => {
    const seen = this.observedLocks.get(key);
    if (!seen || !sameValue(seen.lock, lock)) {
      this.observedLocks.set(key, { lock, since: performance.now() });
      return true;
    }
    return performance.now() - seen.since < NOTES_STALE_MS;
  };
  private writer = generateId();
  private volatile: DraftEdit[] = [];
  private localChain: Promise<void> = Promise.resolve();
  private state: GameSyncSnapshot;
  private dataState: Pick<GameSyncSnapshot, 'raw' | 'game' | 'loading' | 'error'>;

  constructor(readonly gameId: string) {
    this.queue = emptyQueue(gameId);
    this.state = { raw: null, game: null, loading: true, error: null, queue: this.queue, localWrites: 0, storageError: null, syncing: false };
    this.dataState = this.state;
  }

  getSnapshot = (): GameSyncSnapshot => this.state;
  getDataSnapshot = () => this.dataState;
  getRemote = () => this.confirmedBase();
  getRecovery = () => ({ ...this.queue, unpersisted: this.volatile });

  private confirmedBase = (): RawGame | null => {
    const cached = this.queue.cachedGame;
    if (this.unpersistedCommit && (!cached || nextSyncMetadata(this.unpersistedCommit).revision > nextSyncMetadata(cached).revision)
      && (!this.remote || nextSyncMetadata(this.unpersistedCommit).revision > nextSyncMetadata(this.remote).revision)) {
      return withImprovementIds(this.unpersistedCommit);
    }
    // Another tab can acknowledge a draft in IndexedDB before this tab's
    // live listener receives that revision. Removing the draft must not roll
    // back the UI or remount an open editor against an older version.
    if (cached && (this.remote
      ? nextSyncMetadata(cached).revision > nextSyncMetadata(this.remote).revision
      : this.remoteFromCache)) return withImprovementIds(cached);
    return this.remote && withImprovementIds(this.remote);
  };

  private publish = (patch: Partial<GameSyncSnapshot> = {}) => {
    const confirmed = this.confirmedBase();
    let raw = confirmed;
    if (raw) {
      for (const edit of [this.queue.sending, this.queue.conflict, ...this.queue.pending, ...this.volatile]) {
        // Only a committed restore can replace the visible game. Drafts
        // from another generation remain recoverable in review.
        if (!edit || edit.restore || edit.generation !== gameGeneration(raw)) continue;
        if (isPlainObject(confirmed?.sync) && confirmed.sync.lastWrite === edit.id) continue;
        // A later write can obscure the receipt of a committed adjustment.
        // Show confirmed stats until the receipt check settles that ambiguity.
        if (edit.deltas && (edit === this.queue.conflict || (edit === this.queue.sending
          && edit.deltaRevision !== nextSyncMetadata(confirmed ?? {}).revision - 1))) continue;
        raw = projectEdit(raw, edit);
      }
    }
    let game: GameSession | null = null;
    let error = patch.error === undefined ? this.state.error : patch.error;
    try { if (raw) game = sameValue(raw, this.state.raw) ? this.state.game : parseGameSession(raw, this.gameId); }
    catch { error = "This game's data couldn't be read."; }
    // Status changes preserve data identity, avoiding another game-wide render.
    if (sameValue(raw, this.state.raw)) { raw = this.state.raw; game = this.state.game; }
    if (this.unpersistedCommit && !patch.storageError) {
      patch.storageError = this.cacheWarning + ', but the offline copy could not be updated. Keep this page open and retry.';
    }
    this.state = { ...this.state, ...patch, raw, game, error, queue: this.queue };
    if (raw !== this.dataState.raw || error !== this.dataState.error || this.state.loading !== this.dataState.loading) {
      this.dataState = { raw, game, error, loading: this.state.loading };
    }
    this.listeners.forEach((listener) => listener());
  };

  private reload = async () => {
    try {
      this.queue = await changeQueue(this.gameId);
      this.hydrated = true;
      this.publish({ storageError: this.volatile.length ? this.state.storageError : null, loading: !this.loadedRemote });
      this.schedule();
      this.scheduleRetry();
    } catch {
      this.hydrated = true;
      this.publish({ loading: !this.loadedRemote, storageError: 'Could not preserve changes on this device. Keep this page open and retry.' });
    }
  };

  private beforeUnload = (event: BeforeUnloadEvent) => {
    if (this.volatile.length) { event.preventDefault(); event.returnValue = ""; }
  };

  private beforeBuildReload = (event: Event) => {
    if (this.volatile.length || this.state.storageError) event.preventDefault();
  };

  private online = () => { void this.retry(); };
  private flush = () => { this.schedule(0); };
  private storage = (event: StorageEvent) => { if (event.key === 'hearthfire:drafts-changed') void this.reload(); };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (!this.unsubscribe) {
      this.hydrated = false;
      this.loadedRemote = false;
      this.publish({ loading: true });
      this.ready = this.reload();
      this.unsubscribe = onSnapshot(doc(db, GAMES_COLLECTION, this.gameId), (snapshot) => {
        this.loadedRemote = true;
        this.remoteFromCache = snapshot.metadata?.fromCache ?? false;
        this.remote = snapshot.exists() ? snapshot.data() : null;
        const locks = this.remote?.notesLocks;
        if (isPlainObject(locks)) {
          for (const [key, lock] of Object.entries(locks)) {
            if (isPlainObject(lock)) this.lockActive(key, lock);
            else this.observedLocks.delete(key);
          }
        }
        const sync = this.remote?.sync;
        const incompatible = isPlainObject(sync) && typeof sync.protocol === 'number' && sync.protocol > SYNC_PROTOCOL;
        this.publish({ loading: !this.hydrated, error: incompatible ? 'A newer Hearthfire version is required. Reload this page.' : null });
        this.schedule();
      }, () => {
        this.loadedRemote = true;
        this.publish({ loading: false, error: 'Could not load game updates. Check your connection and access, then reload.' });
      });
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          this.channel = new BroadcastChannel(`hearthfire-drafts:${this.gameId}`);
          this.channel.onmessage = () => { void this.reload(); };
        } catch { /* Storage events provide the fallback. */ }
      }
      window.addEventListener('beforeunload', this.beforeUnload);
      window.addEventListener('hearthfire:before-build-reload', this.beforeBuildReload);
      window.addEventListener('online', this.online);
      window.addEventListener('storage', this.storage);
      window.addEventListener('pagehide', this.flush);
      window.addEventListener('hearthfire:flush', this.flush);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  };

  stop = () => {
    this.unsubscribe?.(); this.unsubscribe = undefined;
    this.channel?.close(); this.channel = undefined;
    this.observedLocks.clear();
    clearTimeout(this.timer); this.timer = undefined;
    clearTimeout(this.retryTimer); this.retryTimer = undefined;
    if (!this.volatile.length) {
      window.removeEventListener('beforeunload', this.beforeUnload);
      window.removeEventListener('hearthfire:before-build-reload', this.beforeBuildReload);
    }
    window.removeEventListener('online', this.online);
    window.removeEventListener('storage', this.storage);
    window.removeEventListener('pagehide', this.flush);
    window.removeEventListener('hearthfire:flush', this.flush);
  };

  private notifyTabs = () => {
    if (this.channel) this.channel.postMessage('changed');
    else {
      try { localStorage.setItem('hearthfire:drafts-changed', generateId()); } catch { /* IndexedDB is the durable store. */ }
    }
  };

  private persistVolatile = async (): Promise<void> => {
    const save = this.localChain.catch(() => {}).then(async () => {
      const drafts = [...this.volatile];
      if (!drafts.length) return;
      const confirmed = this.confirmedBase();
      this.queue = await changeQueue(this.gameId, (initial) => drafts.reduce((queue, original) => {
        const edit = { ...original };
        // A newer edit can arrive before React has rendered an earlier local
        // acceptance. Chain it after this writer's frozen assignment only.
        const sending = queue.sending;
        if (sending?.writer === this.writer && sending.generation === edit.generation) {
          edit.changes = edit.changes.map((change) => {
            const previous = sending.changes.find((c) => sameValue(c.path, change.path));
            return previous && sameValue(previous.before, change.before) ? { ...change, before: previous.after } : change;
          });
        }
        const pending = [...queue.pending];
        const last = pending[pending.length - 1];
        // Lock acquisition splits notes into separate batches. They still
        // belong to the same writer, even before React renders its last edit.
        if (last && last.writer === this.writer && last.generation === edit.generation) {
          edit.changes = edit.changes.map((change) => {
            const previous = [...last.changes].reverse().find((c) => sameValue(c.path, change.path));
            return previous && sameValue(previous.before, change.before) ? { ...change, before: previous.after } : change;
          });
        }
        if (last && last.writer === this.writer && last.generation === edit.generation
          && !last.waitForReview && last.notesKey === edit.notesKey && last.leaseToken === edit.leaseToken && sameTarget(last, edit)
          && !last.deltas && !edit.deltas && !last.order && !edit.order && !last.restore && !edit.restore) {
          pending[pending.length - 1] = { ...last, paidMode: edit.paidMode, changes: composeChanges(last.changes, edit.changes), releaseLock: last.releaseLock || edit.releaseLock };
        } else pending.push(edit);
        return recoverRejected({ ...queue, pending, cachedGame: confirmed && (!queue.cachedGame || nextSyncMetadata(confirmed).revision > nextSyncMetadata(queue.cachedGame).revision) ? confirmed : queue.cachedGame });
      }, initial));
      const ids = new Set(drafts.map((draft) => draft.id));
      this.volatile = this.volatile.filter((draft) => !ids.has(draft.id));
    });
    this.localChain = save;
    await save;
  };

  enqueue = async (base: RawGame, changes: FieldChange[], label: string, extra: Partial<DraftEdit> = {}): Promise<void> => {
    if (!changes.length && !extra.deltas && !extra.order && !extra.restore && !extra.releaseLock) return;
    const edit: DraftEdit = {
      id: generateId(), writer: this.writer, generation: gameGeneration(base), label, changes,
      createdAt: Date.now(), ...extra,
      ...(extra.order ? { orderBefore: extra.orderBefore ?? characterIds(base) } : {}),
      ...(extra.restore ? { restoreRevision: nextSyncMetadata(base).revision - 1 } : {}),
      ...(extra.notesKey ? { notesClient: NOTES_CLIENT_ID } : {}),
    };
    this.volatile.push(edit);
    this.publish({ localWrites: this.state.localWrites + 1 });
    try {
      await this.ready;
      await this.persistVolatile();
      this.publish({ storageError: null });
      this.notifyTabs();
      this.schedule(changes.some((change) => change.path[0] === 'diceRolls') ? 0 : SEND_DELAY);
    } catch (error) {
      this.publish({ storageError: 'Could not preserve changes on this device. Keep this page open and retry.' });
      throw error;
    } finally { this.publish({ localWrites: this.state.localWrites - 1 }); }
  };

  private schedule = (delay = SEND_DELAY) => {
    // Snapshots, tab notifications and new edits must never postpone an
    // existing send. An explicit flush or a roll can bring it forward.
    if (this.timer !== undefined && delay > 0) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.listeners.size || this.running || this.state.storageError || !navigator.onLine) return;
    if (canSend(this.queue)) {
      this.timer = setTimeout(() => { this.timer = undefined; void this.send(); }, delay);
    }
  };

  private scheduleRetry = () => {
    if (this.retryTimer || !this.listeners.size || !navigator.onLine || !this.queue.retryable || !this.queue.sending) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.retryCount++, 5));
    const failed = this.queue.sending?.id;
    if (!failed) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = undefined; void this.retry(failed); }, delay);
  };

  // Concurrent tabs may send the same frozen batch. Its receipt is written in
  // the game transaction, so a second sender or a restart cannot replay it.
  send = (): Promise<void> => {
    if (this.sendingPromise) return this.sendingPromise;
    const attempt = this.sendBatch();
    this.sendingPromise = attempt;
    void attempt.finally(() => { this.sendingPromise = undefined; }).catch(() => {});
    return attempt;
  };

  private sendBatch = async (): Promise<void> => {
    if (this.running || !navigator.onLine) return;
    this.running = true;
    let edit: DraftEdit | undefined;
    try {
      await this.ready;
      this.queue = await changeQueue(this.gameId, (queue) => {
        if (queue.sending) return queue;
        const index = nextPending(queue);
        if (index < 0) return queue;
        const pending = [...queue.pending];
        const [first] = pending.splice(index, 1);
        const [sending, ...rolls] = splitRolls(first);
        pending.splice(index, 0, ...rolls);
        if (sending.deltas) sending.deltaRevision = nextSyncMetadata(this.confirmedBase() ?? {}).revision - 1;
        return { ...queue, sending, pending };
      });
      edit = this.queue.sending;
      if (!edit || !canSend(this.queue)) return;
      const batch = edit;
      this.publish({ syncing: true });
      this.notifyTabs();
      const ref = doc(db, GAMES_COLLECTION, this.gameId);
      const receipt = doc(db, GAMES_COLLECTION, this.gameId, 'writes', batch.id);
      const committed = await runGameTransaction(ref, async (tx, observed) => {
        const done = await tx.get(receipt);
        const snapshot = await tx.get(ref);
        if (done.exists()) return snapshot.exists() ? snapshot.data() : null;
        if (!snapshot.exists()) throw new EditConflict('This game was deleted. Your draft is still on this device.');
        const raw = snapshot.data();
        observed(raw);
        if (isPlainObject(raw.sync) && Number(raw.sync.protocol) > SYNC_PROTOCOL) throw new Error('Reload Hearthfire before syncing.');
        if (batch.restore && batch.writer !== this.writer) throw new EditConflict('Start a new import to restore this backup.');
        let next = projectEdit(raw, batch, true);
        // Inserts append in commit order. A player's clock can be arbitrarily far behind.
        if (Array.isArray(next.diceRolls) && next.diceRolls.length > ROLL_LOG_CAP) {
          next = { ...next, diceRolls: next.diceRolls.slice(-ROLL_LOG_CAP) };
        }
        if (batch.notesKey) {
          const key = batch.notesKey;
          const lock = isPlainObject(raw.notesLocks) ? raw.notesLocks[key] : undefined;
          const activeOther = isPlainObject(lock) && lock.clientId !== batch.notesClient && this.lockActive(key, lock);
          const staleToken = batch.leaseToken && (!isPlainObject(lock) || lock.token !== batch.leaseToken);
          const changesContent = batch.changes.some((change) => !sameValue(readPath(raw, change.path), change.after));
          if ((activeOther || staleToken) && changesContent) throw new EditConflict('Someone else is editing these notes. Your draft is preserved.');
          if (batch.releaseLock && isPlainObject(lock) && lock.token === batch.leaseToken) {
            next = { ...next, notesLocks: { ...(isPlainObject(next.notesLocks) ? next.notesLocks : {}), [key]: null } };
          }
        }
        next = { ...next, sync: { ...nextSyncMetadata(raw, batch.restore ? batch.id : gameGeneration(raw)), lastWrite: batch.id } };
        if (batch.restore) tx.set(ref, next);
        else {
          const patch = Object.fromEntries(Object.entries(next).filter(([key, value]) => !sameValue(raw[key], value)));
          tx.update(ref, patch);
        }
        tx.set(receipt, { generation: batch.generation, committedAt: Date.now() });
        return next;
      });
      if (committed && this.remote && nextSyncMetadata(committed).revision > nextSyncMetadata(this.remote).revision) this.remote = committed;
      this.queue = await changeQueue(this.gameId, (queue) => queue.sending?.id === batch.id
        ? { ...cacheCommit(queue, committed), sending: undefined, error: queue.conflict ? queue.error : undefined, retryable: undefined, lastSavedAt: Date.now() } : queue);
      this.retryCount = 0;
    } catch (error) {
      if (edit) {
        const batch = edit;
        const code = syncErrorCode(error);
        try {
          this.queue = await changeQueue(this.gameId, (queue) => {
            if (queue.sending?.id !== batch.id) return queue;
            const retryable = !batch.restore && TRANSIENT.has(code);
            const lastFailure = error instanceof EditConflict ? queue.lastFailure : { code, at: Date.now() };
            if (queue.conflict) {
              // A failed roll must never replace the draft being reviewed.
              if (retryable) return { ...queue, retryable, lastFailure };
              return { ...queue, sending: undefined, retryable: false, lastFailure,
                pending: [{ ...batch, waitForReview: true }, ...queue.pending] };
            }
            if (error instanceof EditConflict) return { ...queue, sending: undefined, conflict: batch, error: error.message, retryable: false };
            if (batch.restore) return { ...queue, sending: undefined, conflict: batch, retryable: false, lastFailure,
              error: 'Restore failed. Review the shared game before starting a new import.' };
            if (code === 'invalid-argument' || code === 'out-of-range') {
              return recoverRejected({ ...queue, sending: undefined, conflict: { ...batch, rejected: true },
                error: INVALID_WRITE_MESSAGE, retryable: false, lastFailure });
            }
            return { ...queue, retryable, lastFailure,
              error: 'Could not sync. Your draft is preserved on this device. Retry after checking your connection.' };
          });
        } catch {
          // The immutable batch remains durable even if local cleanup fails.
          // Its receipt makes the next attempt safe after a server commit.
          this.publish({ storageError: 'Could not update local drafts. Keep this page open and retry.' });
        }
      } else this.publish({ storageError: 'Could not read the saved drafts. Keep this page open and retry.' });
    } finally {
      this.running = false;
      this.publish({ syncing: false });
      this.notifyTabs();
      this.schedule(0);
      this.scheduleRetry();
    }
  };

  retry = async (failedBatch?: string) => {
    clearTimeout(this.retryTimer); this.retryTimer = undefined;
    try {
      await this.persistVolatile();
      const commit = this.unpersistedCommit;
      this.queue = await changeQueue(this.gameId, (queue) => {
        if (commit) queue = cacheCommit(queue, commit);
        // A timer in another tab may outlive the failure it was set for.
        if (failedBatch && (!queue.retryable || queue.sending?.id !== failedBatch)) return queue;
        return { ...queue, error: queue.conflict ? queue.error : undefined, retryable: undefined };
      });
      if (this.unpersistedCommit === commit) this.unpersistedCommit = undefined;
      this.publish({ storageError: null });
      this.notifyTabs();
      this.schedule(0);
      // A different tab may have advanced to a new failed batch and then closed.
      if (failedBatch && failedBatch !== this.queue.sending?.id) this.retryCount = 0;
      this.scheduleRetry();
    } catch { this.publish({ storageError: 'Could not access local drafts. Keep this page open.' }); }
  };

  resolveConflict = async (keepMine: boolean, reviewed: RawGame | null = this.confirmedBase(), reviewedDraft = conflictReview(this.queue).conflict): Promise<void> => {
    const remote = reviewed;
    if (!remote) throw new Error('Load the shared game before resolving this draft.');
    this.queue = await changeQueue(this.gameId, (queue) => {
      const { conflict, pending } = conflictReview(queue);
      if (!conflict) return queue;
      if (!sameValue(conflict, reviewedDraft)) throw new Error('Your draft changed. Review the latest version before choosing.');
      const rebased = { ...conflict, rejected: undefined, id: generateId(), generation: gameGeneration(remote), leaseToken: undefined,
        ...(conflict.order ? { orderBefore: characterIds(remote) } : {}),
        changes: conflict.changes.map((change) => ({ ...change, before: readPath(remote, change.path) })) };
      return { ...queue, conflict: undefined, error: undefined, retryable: undefined, pending: keepMine ? [rebased, ...pending] : pending };
    });
    this.publish(); this.notifyTabs(); this.schedule(0);
  };

  burnRoll = async (characterId: string, rollId: string, originalTotal: number, band: string | null): Promise<void> => {
    const generation = gameGeneration(this.state.raw ?? {});
    await this.ready;
    await this.persistVolatile();
    // Only the roll and eligibility inputs must be settled. A review of an
    // unrelated field can stay open while this payment commits.
    const dependsOn = (edit?: DraftEdit) => !!edit && (edit.restore || edit.changes.some(({ path }) =>
      pathsOverlap(path, ['diceRolls', { id: rollId }])
      || pathsOverlap(path, ['characters', { id: characterId }, 'level'])
      || ['statXp', 'statLevel', 'background', 'arcanaMajor'].some((key) =>
        pathsOverlap(path, ['characters', { id: characterId }, 'data', key]))));
    for (;;) {
      this.queue = await changeQueue(this.gameId);
      const { conflict, sending, pending } = this.queue;
      const waiting = dependsOn(sending) || pending.some(dependsOn);
      if (!navigator.onLine || this.state.storageError || dependsOn(conflict) || (waiting && !canSend(this.queue))) {
        throw new Error('Sync your character and roll before burning XP.');
      }
      if (!waiting) break;
      await this.send();
    }
    const ref = doc(db, GAMES_COLLECTION, this.gameId);
    const committed = await runGameTransaction(ref, async (tx, observed) => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists()) throw new Error('Game not found.');
      const raw = snapshot.data();
      observed(raw);
      if (gameGeneration(raw) !== generation) throw new Error('The game was restored. Roll again.');
      if (isPlainObject(raw.sync) && Number(raw.sync.protocol) > SYNC_PROTOCOL) throw new Error('Reload Hearthfire before syncing.');
      const character = raw.characters?.find((c: { id: string }) => c.id === characterId);
      const rolls = Array.isArray(raw.diceRolls) ? raw.diceRolls : [];
      const roll = rolls.find((r) => r.id === rollId && r.characterId === characterId);
      if (!character || !roll) throw new Error('The character or roll is no longer available.');
      if (roll.burned && roll.total === originalTotal + 1) return raw;
      if (roll.burned || roll.total !== originalTotal) throw new Error('The roll has changed.');
      requireBurnBrightly({ ...character.data, statLevel: character.data?.statLevel || String(character.level ?? 1) });
      const data = { ...character.data, statXp: String(Number(character.data.statXp) - BURN_BRIGHTLY_COST) };
      const patch = {
        characters: raw.characters.map((c: typeof character) => c.id === characterId ? { ...c, data } : c),
        diceRolls: rolls.map((r) => r.id === rollId ? { ...r, burned: true, mod: r.mod + 1, total: r.total + 1, band } : r),
        sync: nextSyncMetadata(raw),
      };
      tx.update(ref, patch);
      return { ...raw, ...patch };
    });
    await this.rememberCommit(committed, 'XP was spent');
  };

  // Never put a destructive import in the autosave queue. Once this request
  // fails, reconnecting or reopening Home cannot run it again.
  restoreGame = async (base: RawGame, backup: RawGame): Promise<void> => {
    await this.ready;
    const queue = await changeQueue(this.gameId);
    if (this.volatile.length || queue.pending.length || queue.sending || queue.conflict || this.state.storageError) {
      throw new Error('Resolve and sync pending changes before restoring.');
    }
    if (!navigator.onLine) throw new Error('Reconnect before restoring a game.');
    const ref = doc(db, GAMES_COLLECTION, this.gameId);
    const generation = generateId();
    const committed = await runGameTransaction(ref, async (tx, observed) => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists()) throw new Error('Game not found.');
      const raw = snapshot.data();
      observed(raw);
      if (gameGeneration(raw) === generation) return raw;
      if (gameGeneration(raw) !== gameGeneration(base) || nextSyncMetadata(raw).revision !== nextSyncMetadata(base).revision
        || (isPlainObject(raw.sync) && Number(raw.sync.protocol) > SYNC_PROTOCOL)) {
        throw new EditConflict('The game changed. Review the latest game before restoring again.');
      }
      const restored = { ...backup, notesLocks: {}, sync: { ...nextSyncMetadata(raw, generation), lastWrite: generation } };
      tx.set(ref, restored);
      return restored;
    });
    await this.rememberCommit(committed, 'Game restored');
  };

  private rememberCommit = async (committed: RawGame, message: string) => {
    if (!this.remote || nextSyncMetadata(committed).revision > nextSyncMetadata(this.remote).revision) this.remote = committed;
    try {
      this.queue = await changeQueue(this.gameId, (queue) => cacheCommit(queue, committed));
      this.notifyTabs();
    } catch {
      // Retry only the local cache write, never the server mutation.
      if (!this.unpersistedCommit || nextSyncMetadata(committed).revision > nextSyncMetadata(this.unpersistedCommit).revision) {
        this.unpersistedCommit = committed;
        this.cacheWarning = message;
      }
    }
    this.publish();
  };

  claimNotes = async (key: string): Promise<boolean> => {
    const token = generateId();
    this.claims.set(key, token);
    // A pause queues a release; the next keystroke may arrive before it is
    // sent. Finish that hold's immutable batches before replacing its token,
    // otherwise our own release is rejected as an obsolete editor's write.
    await this.ready;
    await this.persistVolatile();
    for (;;) {
      this.queue = await changeQueue(this.gameId);
      const outstanding = [this.queue.sending, ...this.queue.pending].some((edit) =>
        edit?.writer === this.writer && edit.notesKey === key && edit.leaseToken);
      if (!outstanding) break;
      if (this.queue.conflict || this.queue.error || this.state.storageError || !navigator.onLine || this.claims.get(key) !== token) return false;
      await this.send();
    }
    let claimed = false;
    const ref = doc(db, GAMES_COLLECTION, this.gameId);
    await runGameTransaction(ref, async (tx, observed) => {
      claimed = false;
      if (this.claims.get(key) !== token) return;
      const snapshot = await tx.get(ref);
      if (!snapshot.exists()) throw new Error('Game not found.');
      const raw = snapshot.data();
      observed(raw);
      const lock = isPlainObject(raw.notesLocks) ? raw.notesLocks[key] : undefined;
      if (isPlainObject(lock) && lock.clientId !== NOTES_CLIENT_ID && this.lockActive(key, lock)) return;
      tx.update(ref, { [`notesLocks.${key}`]: { clientId: NOTES_CLIENT_ID, token, at: Date.now() }, sync: nextSyncMetadata(raw) });
      claimed = true;
    });
    claimed = claimed && this.claims.get(key) === token;
    if (claimed) this.holds.set(key, token);
    return claimed;
  };

  notesToken = (key: string) => this.holds.get(key);
  forgetNotesToken = (key: string, token: string | undefined) => {
    if (this.holds.get(key) === token) this.holds.delete(key);
  };

  refreshNotes = async (key: string): Promise<void> => {
    const token = this.holds.get(key);
    if (!token) return;
    const ref = doc(db, GAMES_COLLECTION, this.gameId);
    await runGameTransaction(ref, async (tx, observed) => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists()) return;
      const raw = snapshot.data();
      observed(raw);
      const lock = isPlainObject(raw.notesLocks) ? raw.notesLocks[key] : undefined;
      if (!isPlainObject(lock) || lock.token !== token) return;
      tx.update(ref, { [`notesLocks.${key}.at`]: Date.now(), sync: nextSyncMetadata(raw) });
    });
  };
}

const stores = new Map<string, GameSync>();
export const continueGameSync = (gameId: string) => {
  const current = stores.get(gameId);
  if (current) return current.subscribe(() => {});
  // A cold Home reload has no in-memory store. Only start a Firestore
  // listener when this device actually has queued work for the remembered game.
  let active = true;
  let stop: (() => void) | undefined;
  void changeQueue(gameId).then((queue) => {
    if (active && (queue.pending.length || queue.sending)) stop = getGameSync(gameId).subscribe(() => {});
  }).catch(() => { /* Opening the game surfaces storage errors with recovery actions. */ });
  return () => { active = false; stop?.(); };
};
export const getGameSync = (gameId: string): GameSync => {
  let store = stores.get(gameId);
  if (!store) { store = new GameSync(gameId); stores.set(gameId, store); }
  return store;
};
