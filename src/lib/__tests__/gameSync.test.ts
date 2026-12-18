import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { firestoreMockModule, firestoreStore } from '@/test/firestoreMock';
vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase/firestore', () => firestoreMockModule());
import { conflictReview, continueGameSync, GameSync, getGameSync } from '../gameSync';
import { changeQueue } from '../syncStorage';
import { diffValues } from '../syncChanges';
import { runTransaction } from 'firebase/firestore';

let count = 0;
let id: string;
const stops: (() => void)[] = [];
const base = { name: 'Game', createdAt: 0, characters: [], notes: { gm: 'Original' } };
beforeEach(() => {
  id = 'sync-test-' + ++count;
  firestoreStore.set('games/' + id, base);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
});
afterEach(() => { vi.restoreAllMocks(); stops.splice(0).forEach((stop) => stop()); Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); });
const client = async () => {
  const store = new GameSync(id);
  stops.push(store.subscribe(() => {}));
  await waitFor(() => expect(store.getSnapshot().loading).toBe(false));
  return store;
};
const send = async (store: GameSync) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  await store.send();
};

const roll = {
  id: 'r1', characterId: 'c', characterName: 'C', moveName: 'Aid', stat: 'nothing',
  mode: 'normal', dice: [2, 5], mod: 0, total: 7, band: null, createdAt: 1,
};
const rollChange = diffValues(undefined, roll, ['diceRolls', { id: roll.id }]);

describe('roll synchronization', () => {
  const payable = {
    ...base, characters: [{ id: 'c', name: 'C', playbook: 'heavy', level: 1, data: { statXp: '12' } }],
    diceRolls: [roll],
  };

  it('never retries a failed import on reconnect', async () => {
    const store = await client();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    vi.mocked(runTransaction).mockRejectedValueOnce({ code: 'unavailable' });
    const backup = { ...base, name: 'Backup' };
    await expect(store.restoreGame(base, backup)).rejects.toMatchObject({ code: 'unavailable' });
    await store.retry();
    await store.send();
    expect(firestoreStore.get('games/' + id)).toEqual(base);
    expect((await changeQueue(id)).pending).toHaveLength(0);
    await store.restoreGame(base, backup);
    expect(firestoreStore.get('games/' + id)).toMatchObject({ name: 'Backup', notesLocks: {} });
    await expect(store.restoreGame(base, base)).rejects.toThrow(/changed/);
  });

  it('keeps a newer payment in the cache when a delayed receipt is processed', async () => {
    firestoreStore.set('games/' + id, payable);
    const store = await client();
    await store.enqueue(payable, diffValues('Game', 'Rename', ['name']), 'Name');
    const implementation = vi.mocked(runTransaction).getMockImplementation()!;
    vi.mocked(runTransaction).mockImplementationOnce(async (...args) => {
      const result = await implementation(...args);
      const other = new GameSync(id);
      await other.burnRoll('c', roll.id, 7, null);
      return result;
    });
    await send(store);
    expect((await changeQueue(id)).cachedGame).toMatchObject({
      name: 'Rename', characters: [{ data: { statXp: '10' } }], diceRolls: [{ burned: true, total: 8 }],
    });
  });

  it('sends persisted rolls from a cold Home load without opening the game', async () => {
    const previous = await client();
    await previous.enqueue(base, rollChange, 'Dice roll');
    previous.stop();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    stops.push(continueGameSync(id));
    await waitFor(() => expect(firestoreStore.get('games/' + id)?.diceRolls).toEqual([roll]), { timeout: 3000 });
  });

  it('cannot undo a paid modifier through a stale roll edit or by rebasing it', async () => {
    firestoreStore.set('games/' + id, payable);
    const store = await client();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    await store.burnRoll('c', roll.id, 7, null);
    const paid = { ...roll, burned: true, mod: 1, total: 8 };
    await store.enqueue(payable, diffValues(paid, roll, ['diceRolls', { id: roll.id }]), 'Dice roll');
    expect(store.getSnapshot().game?.diceRolls?.[0].burned).toBe(true);
    await store.send();
    expect(store.getSnapshot().queue.conflict).toBeDefined();
    await store.resolveConflict(true);
    await store.send();
    expect(store.getSnapshot().queue.conflict).toBeDefined();
    await store.resolveConflict(false);
    await store.burnRoll('c', roll.id, 7, null);
    expect(firestoreStore.get('games/' + id)).toMatchObject({
      characters: [{ data: { statXp: '10' } }], diceRolls: [paid],
    });
  });

  it('lets rolls pass a rejected assignment and sends its correction against the original baseline', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Original', 'Too long', ['notes', 'gm']), 'Notes', { notesKey: 'gm' });
    vi.mocked(runTransaction).mockRejectedValueOnce({ code: 'invalid-argument' });
    await send(store);
    const failed = store.getSnapshot().queue.conflict!;
    expect(failed.rejected).toBe(true);
    await store.enqueue(base, rollChange, 'Dice roll');
    await store.send();
    expect(firestoreStore.get('games/' + id)?.diceRolls).toEqual([roll]);
    expect(store.getSnapshot().queue.conflict?.id).toBe(failed.id);
    await store.enqueue(base, diffValues('Too long', 'Short', ['notes', 'gm']), 'Notes', { notesKey: 'gm' });
    await store.send();
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Short' });
    expect(store.getSnapshot().queue.conflict).toBeUndefined();
    expect(firestoreStore.has(`games/${id}/writes/${failed.id}`)).toBe(false);
  });

  it('repairs the offline XP and roll on retry after a failed cache write', async () => {
    firestoreStore.set('games/' + id, payable);
    const store = await client();
    await changeQueue(id, (q) => ({ ...q, cachedGame: payable }));
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError'); });
    await store.burnRoll('c', roll.id, 7, null);
    put.mockRestore();
    expect(store.getSnapshot().storageError).toContain('XP was spent');
    firestoreStore.emitCached('games/' + id, payable);
    expect(store.getSnapshot().game?.diceRolls?.[0].burned).toBe(true);
    await store.retry();
    expect((await changeQueue(id)).cachedGame).toMatchObject({
      characters: [{ data: { statXp: '10' } }], diceRolls: [{ burned: true, total: 8 }],
    });
    expect(store.getSnapshot().storageError).toBeNull();
  });

  it('can pay during an unrelated review but waits for disputed XP', async () => {
    firestoreStore.set('games/' + id, payable);
    const store = await client();
    await store.enqueue(payable, diffValues('Old', 'Mine', ['name']), 'Name');
    await send(store);
    await store.burnRoll('c', roll.id, 7, null);
    expect(store.getSnapshot().queue.conflict?.label).toBe('Name');
    expect(firestoreStore.get('games/' + id)).toMatchObject({ diceRolls: [{ burned: true }] });
    await store.enqueue(payable, diffValues('10', '8', ['characters', { id: 'c' }, 'data', 'statXp']), 'XP');
    await expect(store.burnRoll('c', roll.id, 7, null)).rejects.toThrow(/Sync your character/);
  });

  it('resumes the pending send on returning home without reopening the game', async () => {
    const store = getGameSync(id);
    const leave = store.subscribe(() => {});
    await waitFor(() => expect(store.getSnapshot().loading).toBe(false));
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    await store.enqueue(base, diffValues('Game', 'Renamed', ['name']), 'Name');
    leave();
    stops.push(continueGameSync(id)!);
    await waitFor(() => expect(firestoreStore.get('games/' + id)?.name).toBe('Renamed'), { timeout: 3000 });
  });

  it.each(['internal', 'cancelled', 'resource-exhausted'])('retries %s and keeps the diagnostic after recovery', async (code) => {
    const store = await client();
    await store.enqueue(base, rollChange, 'Dice roll');
    vi.mocked(runTransaction).mockRejectedValueOnce(Object.assign(new Error('private game path'), { code }));
    await send(store);
    const failure = store.getSnapshot().queue;
    expect(failure.retryable).toBe(true);
    expect(failure.lastFailure).toEqual({ code, at: expect.any(Number) });
    expect(JSON.stringify(failure)).not.toContain('private game path');
    const receipt = failure.sending!.id;
    await waitFor(() => expect(store.getSnapshot().queue.sending).toBeUndefined(), { timeout: 3500 });
    expect(firestoreStore.get('games/' + id)?.diceRolls).toEqual([roll]);
    expect(firestoreStore.has(`games/${id}/writes/${receipt}`)).toBe(true);
    expect(store.getSnapshot().queue.lastFailure).toEqual(failure.lastFailure);
    expect(store.getSnapshot().queue.error).toBeUndefined();
  });

  it('reschedules a newer failed batch after the other tab closes', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Game', 'Renamed', ['name']), 'Name');
    await store.enqueue(base, rollChange, 'Dice roll');
    vi.mocked(runTransaction).mockRejectedValueOnce({ code: 'unavailable' });
    await send(store);
    const old = store.getSnapshot().queue.sending!.id;
    // The other tab finished the first batch, failed on the next, then closed.
    await changeQueue(id, (q) => ({ ...q, sending: q.pending[0], pending: [] }));
    await store.retry(old);
    expect(store.getSnapshot().queue.retryable).toBe(true);
    await waitFor(() => expect(store.getSnapshot().queue.sending).toBeUndefined(), { timeout: 3500 });
    expect(firestoreStore.get('games/' + id)?.diceRolls).toEqual([roll]);
  });

  it('does not automatically retry a permission denial or retain arbitrary error text', async () => {
    const store = await client();
    await store.enqueue(base, rollChange, 'Dice roll');
    for (const code of ['permission-denied', 'secret-path']) {
      vi.mocked(runTransaction).mockRejectedValueOnce({ code });
      await send(store);
      const queue = store.getSnapshot().queue;
      expect(queue.retryable).toBe(false);
      expect(queue.lastFailure?.code).toBe(code === 'permission-denied' ? code : 'unclassified');
      expect(JSON.stringify(queue)).not.toContain('secret-path');
      await store.retry();
    }
    await store.send();
    expect(firestoreStore.get('games/' + id)?.diceRolls).toEqual([roll]);
  });

  it('does not reset a pending send on each incoming snapshot', async () => {
    const store = await client();
    await store.enqueue(base, rollChange, 'Dice roll');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    const attempt = vi.spyOn(store, 'send').mockResolvedValue(undefined);
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 4; i++) {
        firestoreStore.set('games/' + id, { ...base, name: 'Remote ' + i });
        vi.advanceTimersByTime(200);
      }
      expect(attempt).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('keeps a separate HP edit when accepting the shared character name', async () => {
    const character = { id: 'c', name: 'C', playbook: 'heavy', level: 1, data: { statHp: '10' } };
    const game = { ...base, characters: [character] };
    firestoreStore.set('games/' + id, game);
    const store = await client();
    await store.enqueue(game, diffValues('C', 'Mine', ['characters', { id: 'c' }, 'name']), 'Name');
    await store.enqueue(game, diffValues('10', '8', ['characters', { id: 'c' }, 'data', 'statHp']), 'HP');
    firestoreStore.set('games/' + id, { ...game, characters: [{ ...character, name: 'Theirs' }] });
    await send(store);
    expect(store.getSnapshot().queue.conflict?.changes).toHaveLength(1);
    await store.resolveConflict(false);
    await store.send();
    expect(firestoreStore.get('games/' + id)?.characters).toEqual([{ ...character, name: 'Theirs', data: { statHp: '8' } }]);
  });

  it('sends rolls during review and preserves the original conflict through a network failure', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Game', 'Mine', ['name']), 'Name');
    firestoreStore.set('games/' + id, { ...base, name: 'Theirs' });
    await send(store);
    const { conflict, error } = store.getSnapshot().queue;
    expect(conflict).toBeDefined();
    await store.enqueue(base, diffValues('Original', 'Later', ['notes', 'gm']), 'Notes', { notesKey: 'gm' });
    vi.mocked(runTransaction).mockRejectedValueOnce({ code: 'unavailable' });
    await store.enqueue(base, rollChange, 'Dice roll');
    await waitFor(() => expect(store.getSnapshot().queue.retryable).toBe(true));
    await waitFor(() => expect(store.getSnapshot().queue.sending).toBeUndefined(), { timeout: 3500 });
    expect(firestoreStore.get('games/' + id)).toMatchObject({ name: 'Theirs', diceRolls: [roll], notes: base.notes });
    expect(store.getSnapshot().queue).toMatchObject({ conflict, error });
    await store.resolveConflict(false);
    await store.send();
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Later' });
  });

  it('retains both drafts if a roll also conflicts while another edit is under review', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Game', 'Mine', ['name']), 'Name');
    await store.enqueue(base, rollChange, 'Dice roll');
    firestoreStore.set('games/' + id, { ...base, name: 'Theirs', diceRolls: [{ ...roll, total: 9 }] });
    await send(store);
    const first = store.getSnapshot().queue.conflict;
    await store.send();
    expect(store.getSnapshot().queue.conflict).toEqual(first);
    expect(store.getSnapshot().queue.pending[0].changes).toEqual(rollChange);
    await store.resolveConflict(false);
    await store.send();
    expect(store.getSnapshot().queue.conflict?.changes).toEqual(rollChange);
  });

  it('keeps a roll and its mode change when resolving an unrelated conflict', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Game', 'Mine', ['name']), 'Name');
    await store.enqueue(base, rollChange, 'Dice roll');
    const adjusted = { ...roll, mode: 'adv', dice: [2, 5, 6], dropped: 0, total: 11 };
    await store.enqueue(base, diffValues(roll, adjusted, ['diceRolls', { id: roll.id }]), 'Dice roll');
    firestoreStore.set('games/' + id, { ...base, name: 'Theirs' });
    await send(store);
    expect(store.getSnapshot().queue.conflict?.changes.map((c) => c.path)).toEqual([['name']]);
    await store.resolveConflict(false);
    await store.send();
    expect(firestoreStore.get('games/' + id)).toMatchObject({ name: 'Theirs', diceRolls: [adjusted] });
  });

  it('rescues a roll already mixed into a conflict by an older client', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Game', 'Mine', ['name']), 'Name');
    firestoreStore.set('games/' + id, { ...base, name: 'Theirs' });
    await send(store);
    await changeQueue(id, (q) => ({ ...q, conflict: { ...q.conflict!, changes: [...q.conflict!.changes, ...rollChange] } }));
    store.stop();
    const restarted = await client();
    const review = conflictReview(restarted.getSnapshot().queue);
    expect(review.conflict?.changes).toHaveLength(1);
    expect(review.pending).toHaveLength(1);
    await restarted.resolveConflict(false);
    await restarted.send();
    expect(firestoreStore.get('games/' + id)).toMatchObject({ name: 'Theirs', diceRolls: [roll] });
  });
});

describe('durable synchronization', () => {
  const backlog = async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Original', 'Draft 0', ['notes', 'gm']), 'Notes', { notesKey: 'gm', leaseToken: 'obsolete' });
    await send(store);
    const first = (await changeQueue(id)).conflict!;
    await changeQueue(id, (queue) => ({ ...queue, pending: Array.from({ length: 200 }, (_, i) => ({
      ...first, id: 'old-keystroke-' + i, leaseToken: 'old-hold-' + i,
      changes: diffValues('Draft ' + i, 'Draft ' + (i + 1), ['notes', 'gm']),
    })) }));
    store.stop();
    return client();
  };
  it('reviews and applies hundreds of old notes saves as the latest draft once', async () => {
    const store = await backlog();
    const review = conflictReview(store.getSnapshot().queue);
    expect(review.conflict?.changes[0].after).toBe('Draft 200');
    expect(review.pending).toHaveLength(0);
    // Previewing must leave the complete recovery download intact.
    expect(store.getRecovery().pending).toHaveLength(200);
    await store.resolveConflict(true, store.getRemote(), review.conflict);
    await store.send();
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Draft 200' });
    expect((await changeQueue(id)).conflict).toBeUndefined();
    expect((await changeQueue(id)).pending).toHaveLength(0);
  });
  it('keeps the shared version without replaying intermediate notes saves', async () => {
    const store = await backlog();
    await store.resolveConflict(false);
    await store.send();
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Original' });
    expect((await changeQueue(id)).pending).toHaveLength(0);
  });
  it('preserves unrelated edits and stops combining at another writer’s notes', async () => {
    const store = await backlog();
    const queue = store.getSnapshot().queue;
    const unrelated = { ...queue.pending[0], id: 'name', notesKey: undefined, changes: diffValues('Game', 'Renamed', ['name']) };
    const other = { ...queue.pending[50], id: 'other-writer', writer: 'another-screen' };
    const input = { ...queue, pending: [unrelated, ...queue.pending.slice(0, 50), other, ...queue.pending.slice(50)] };
    const review = conflictReview(input);
    expect(review.conflict?.changes[0].after).toBe('Draft 50');
    expect(review.pending).toEqual([unrelated, other, ...queue.pending.slice(50)]);
  });
  it('requires reviewing again if another tab adds notes after the preview', async () => {
    const store = await backlog();
    const review = conflictReview(store.getSnapshot().queue);
    await changeQueue(id, (queue) => ({ ...queue, pending: [...queue.pending, {
      ...queue.conflict!, id: 'newer', changes: diffValues('Draft 200', 'Newer draft', ['notes', 'gm']),
    }] }));
    await expect(store.resolveConflict(true, store.getRemote(), review.conflict)).rejects.toThrow('Your draft changed');
    expect((await changeQueue(id)).pending).toHaveLength(201);
  });
  it('finishes a queued release before resuming typing with a new hold', async () => {
    const store = await client();
    await store.claimNotes('gm');
    const oldToken = store.notesToken('gm');
    await store.enqueue(base, diffValues('Original', 'Paused', ['notes', 'gm']), 'Notes', {
      notesKey: 'gm', leaseToken: oldToken, releaseLock: true,
    });
    store.forgetNotesToken('gm', oldToken);
    // useNotesLock preserves the first resumed keystroke before claiming.
    await store.enqueue(store.getSnapshot().raw!, diffValues('Paused', 'Resuming', ['notes', 'gm']), 'Notes', { notesKey: 'gm' });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    expect(await store.claimNotes('gm')).toBe(true);
    await store.enqueue(store.getSnapshot().raw!, diffValues('Resuming', 'Resumed', ['notes', 'gm']), 'Notes', {
      notesKey: 'gm', leaseToken: store.notesToken('gm'),
    });
    await store.send(); await store.send();
    expect((await changeQueue(id)).conflict).toBeUndefined();
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Resumed' });
  });
  it('chains typing across lock acquisition before React renders the first draft', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Original', 'First', ['notes', 'gm']), 'Notes', { notesKey: 'gm' });
    await store.claimNotes('gm');
    await store.enqueue(base, diffValues('Original', 'Latest', ['notes', 'gm']), 'Notes', {
      notesKey: 'gm', leaseToken: store.notesToken('gm'),
    });
    await send(store); await store.send();
    expect((await changeQueue(id)).conflict).toBeUndefined();
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Latest' });
  });
  it('recovers the latest of several offline drafts after the store restarts', async () => {
    const first = await client();
    await first.enqueue(base, diffValues(base.notes.gm, 'First', ['notes', 'gm']), 'Notes');
    await first.enqueue(first.getSnapshot().raw!, diffValues('First', 'Latest', ['notes', 'gm']), 'Notes');
    first.stop();
    const restarted = await client();
    await waitFor(() => expect(restarted.getSnapshot().game?.notes?.gm).toBe('Latest'));
    await send(restarted);
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Latest' });
    expect((await changeQueue(id)).pending).toHaveLength(0);
  });
  it('preserves competing drafts instead of overwriting the first commit', async () => {
    const a = await client();
    const b = await client();
    await a.enqueue(base, diffValues('Original', 'A', ['notes', 'gm']), 'Notes');
    await b.enqueue(base, diffValues('Original', 'B', ['notes', 'gm']), 'Notes');
    await send(a);
    await send(b);
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'A' });
    expect((await changeQueue(id)).conflict?.changes[0].after).toBe('B');
  });
  it('preserves disjoint edits from stale clients', async () => {
    const a = await client();
    const b = await client();
    await a.enqueue(base, [{ path: ['name'], before: 'Game', after: 'New name' }], 'Name');
    await b.enqueue(base, [{ path: ['notes', 'gm'], before: 'Original', after: 'New notes' }], 'Notes');
    await send(a); await send(b);
    expect(firestoreStore.get('games/' + id)).toMatchObject({ name: 'New name', notes: { gm: 'New notes' } });
  });
  it('shows the shared game when a stale restore is rejected', async () => {
    const store = await client();
    await store.enqueue(base, [], 'Restore', { restore: { ...base, name: 'Backup' } });
    firestoreStore.set('games/' + id, { ...base, name: 'Shared', sync: { revision: 1 } });
    await send(store);
    expect(store.getSnapshot().queue.conflict?.restore?.name).toBe('Backup');
    expect(store.getSnapshot().game?.name).toBe('Shared');
  });

  it('keeps a paid roll and XP together on an offline restart with an older disk snapshot', async () => {
    const game = { ...base, characters: [{ id: 'c', name: 'C', playbook: 'heavy', level: 1, data: { statXp: '8' } }], diceRolls: [roll] };
    firestoreStore.set('games/' + id, game);
    const store = await client();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    await store.burnRoll('c', roll.id, 7, null);
    store.stop();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    const restarted = await client();
    firestoreStore.emitCached('games/' + id, game);
    expect(restarted.getSnapshot().game).toMatchObject({
      characters: [{ data: { statXp: '6' } }], diceRolls: [{ total: 8, burned: true }],
    });
  });

  it('does not replay an acknowledged delta after a crash before local cleanup', async () => {
    firestoreStore.set('games/' + id, { ...base, characters: [{ id: 'a', name: 'A', playbook: 'heavy', level: 1, data: { statHp: '5' } }] });
    const store = await client();
    await store.enqueue(store.getSnapshot().raw!, [], 'HP', { deltas: { characterId: 'a', values: { statHp: -1 } } });
    const queued = (await changeQueue(id)).pending[0];
    await send(store);
    store.stop();
    // The adjustment committed, then another player's edit replaced lastWrite
    // before the crashed browser could remove its frozen batch.
    const latest = firestoreStore.get('games/' + id)!;
    firestoreStore.set('games/' + id, { ...latest, sync: { revision: 2, lastWrite: 'other' } });
    await changeQueue(id, (queue) => ({ ...queue, sending: { ...queued, deltaRevision: 0 } }));
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    const restarted = await client();
    expect(restarted.getSnapshot().game?.characters[0].data?.statHp).toBe('4');
    await send(restarted);
    expect((firestoreStore.get('games/' + id)?.characters as { data: { statHp: string } }[])[0].data.statHp).toBe('4');
  });
  it('keeps newer typing durable while an earlier transaction is in flight', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Original', 'First', ['notes', 'gm']), 'Notes');
    const implementation = vi.mocked(runTransaction).getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(runTransaction).mockImplementationOnce(async (...args) => { await held; return implementation(...args); });
    const first = send(store);
    await waitFor(() => expect(store.getSnapshot().syncing).toBe(true));
    await store.enqueue(store.getSnapshot().raw!, diffValues('First', 'Latest', ['notes', 'gm']), 'Notes');
    expect((await changeQueue(id)).pending[0].changes[0].after).toBe('Latest');
    release(); await first; await store.send();
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Latest' });
    expect((await changeQueue(id)).conflict).toBeUndefined();
  });
  it('serializes concurrent local acceptance without losing either tab’s edits', async () => {
    const a = await client(); const b = await client();
    await Promise.all([
      a.enqueue(base, diffValues('Game', 'Renamed', ['name']), 'Name'),
      b.enqueue(base, diffValues('Original', 'Typed', ['notes', 'gm']), 'Notes'),
    ]);
    expect((await changeQueue(id)).pending).toHaveLength(2);
    await send(a); await send(b);
    expect(firestoreStore.get('games/' + id)).toMatchObject({ name: 'Renamed', notes: { gm: 'Typed' } });
  });
  it('retains a storage failure in memory and persists it on retry', async () => {
    const store = await client();
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError'); });
    await expect(store.enqueue(base, diffValues('Original', 'Recover me', ['notes', 'gm']), 'Notes')).rejects.toThrow();
    expect(store.getSnapshot().storageError).toBeTruthy();
    expect(store.getSnapshot().game?.notes?.gm).toBe('Recover me');
    expect(store.getRecovery().unpersisted).toHaveLength(1);
    put.mockRestore();
    await store.retry();
    expect(store.getSnapshot().storageError).toBeNull();
    expect((await changeQueue(id)).pending[0].changes[0].after).toBe('Recover me');
  });
  it('fences a stale release even when the same client reacquires the notes', async () => {
    const store = await client();
    await store.claimNotes('gm'); const oldToken = store.notesToken('gm');
    await store.claimNotes('gm');
    expect(store.notesToken('gm')).not.toBe(oldToken);
    expect(store.getSnapshot().queue.lastSavedAt).toBeUndefined();
    await store.enqueue(base, diffValues('Original', 'Stale release', ['notes', 'gm']), 'Notes', { notesKey: 'gm', leaseToken: oldToken, releaseLock: true });
    await send(store);
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Original' });
    expect((await changeQueue(id)).conflict?.changes[0].after).toBe('Stale release');
  });
  it('rejects drafts from before a restore and clears old notes locks', async () => {
    const store = await client();
    await store.enqueue(base, [], 'Restore', { restore: { ...base, notes: { gm: 'Restored' }, notesLocks: { gm: { clientId: 'old', at: 0 } } } });
    await send(store);
    expect(firestoreStore.get('games/' + id)?.notesLocks).toEqual({});
    await store.enqueue(base, diffValues('Original', 'Old draft', ['notes', 'gm']), 'Notes');
    await store.send();
    expect((await changeQueue(id)).conflict?.changes[0].after).toBe('Old draft');
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Restored' });
  });
  it('checks the version the user reviewed again before applying a conflict', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Original', 'Mine', ['notes', 'gm']), 'Notes');
    firestoreStore.set('games/' + id, { ...base, notes: { gm: 'Other' } });
    await send(store);
    const reviewed = store.getRemote();
    firestoreStore.set('games/' + id, { ...base, notes: { gm: 'Newer' } });
    await store.resolveConflict(true, reviewed); await store.send();
    expect((await changeQueue(id)).conflict?.changes[0].after).toBe('Mine');
    expect(firestoreStore.get('games/' + id)?.notes).toEqual({ gm: 'Newer' });
  });
  it('does not roll back an open editor when another tab acknowledges before the live listener catches up', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Game', 'Edited', ['name']), 'Name');
    const seen: string[] = [];
    stops.push(store.subscribe(() => { seen.push(store.getSnapshot().game!.name); }));
    await changeQueue(id, (queue) => ({ ...queue, pending: [],
      cachedGame: { ...base, name: 'Edited', sync: { revision: 2 } } }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'hearthfire:drafts-changed' }));
    await waitFor(() => expect(store.getSnapshot().queue.pending).toHaveLength(0));
    firestoreStore.set('games/' + id, { ...base, name: 'Older', sync: { revision: 1 } });
    expect(store.getRemote()?.name).toBe('Edited');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((name) => name === 'Edited')).toBe(true);
    firestoreStore.set('games/' + id, { ...base, name: 'Latest', sync: { revision: 3 } });
    expect(store.getSnapshot().game?.name).toBe('Latest');
  });

  it('recovers the committed baseline when Firestore’s disk cache is older than the acknowledgment', async () => {
    const store = await client();
    await store.enqueue(base, diffValues('Original', 'Confirmed', ['notes', 'gm']), 'Notes');
    await send(store); store.stop();
    const restarted = await client();
    firestoreStore.emitCached('games/' + id, base);
    expect(restarted.getSnapshot().game?.notes?.gm).toBe('Confirmed');
    expect((await changeQueue(id)).pending).toHaveLength(0);
  });
  it('ignores an obsolete release with no content changes and preserves the newer hold', async () => {
    const store = await client();
    await store.claimNotes('gm'); const old = store.notesToken('gm');
    await store.claimNotes('gm'); const current = store.notesToken('gm');
    await store.enqueue(base, [], 'Release', { notesKey: 'gm', leaseToken: old, releaseLock: true });
    await send(store);
    expect((await changeQueue(id)).conflict).toBeUndefined();
    expect(firestoreStore.get('games/' + id)?.notesLocks).toMatchObject({ gm: { token: current } });
  });

});
