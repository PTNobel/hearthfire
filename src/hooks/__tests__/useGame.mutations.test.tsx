import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { firestoreMockModule, firestoreStore } from '@/test/firestoreMock';
import { addToastSpy, toastModuleMock } from '@/test/toastMock';
import { INVALID_WRITE_MESSAGE } from '@/lib/constants';
import { NOTES_CLIENT_ID, NOTES_STALE_MS } from '@/lib/sharedNotes';

vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase/firestore', () => firestoreMockModule());
vi.mock('@/components/app/Toast/ToastContext', () => toastModuleMock());

import { useGame } from '../useGame';
import { getGameSync } from '@/lib/gameSync';
import { changeQueue, emptyQueue } from '@/lib/syncStorage';
import { SaveStatusProvider } from '@/components/app/SaveStatus/SaveStatusProvider';
import { useSaveStatus } from '@/components/app/SaveStatus/SaveStatusContext';
import type { Character, LoggedRoll, NotesLock } from '@/types';

const GAME_PATH = 'games/g1';

const char = (id: string, overrides: Partial<Character> = {}): Character => ({
  id,
  name: `Char ${id}`,
  playbook: 'heavy',
  level: 1,
  ...overrides,
});

const roll = (id: string, overrides: Partial<LoggedRoll> = {}): LoggedRoll => ({
  id,
  characterId: 'a',
  characterName: 'Char a',
  moveName: 'Move A',
  stat: 'WIS',
  dice: [4, 3],
  mod: 1,
  total: 8,
  mode: 'normal',
  band: '7-9',
  createdAt: 1,
  ...overrides,
});

beforeEach(async () => {
  await changeQueue('g1', () => emptyQueue('g1'));
  firestoreStore.reset(); addToastSpy.mockClear();
});

// Mutation assertions inspect the server explicitly after durable acceptance.
const syncWrite = async (accepted: Promise<void>) => {
  await accepted;
  const store = getGameSync('g1');
  await store.send();
  if (store.getSnapshot().queue.error) throw new Error(store.getSnapshot().queue.error);
};

const renderGame = () => renderHook(() => useGame('g1'));

describe('useGame mutations', () => {
  it('commits an Arcana mark and its bonuses once across stale clients', async () => {
    const entry = { id: 'redwood-effigy', marksValue: 0, mysteryMovesChecked: {}, consequencesMarked: {} };
    const before = { arcanaMajor: [entry] };
    const after = { arcanaMajor: [{ ...entry, consequencesMarked: { 'effigy-c2': true } }] };
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a', {
      data: { ...before, statHp: '8', statArmor: '0' },
    })] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const stale = result.current.updateCharacterData;
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        await syncWrite(stale('a', after, before, { statHp: 4, statArmor: 1 }));
      });
      expect(firestoreStore.get(GAME_PATH)?.characters).toMatchObject([{ data: { ...after, statHp: '12', statArmor: '1' } }]);
      expect((await changeQueue('g1')).pending).toHaveLength(0);
    }
    act(() => firestoreStore.set(GAME_PATH, { ...firestoreStore.get(GAME_PATH), characters: [
      char('a', { data: { arcanaMajor: [], statHp: '8', statArmor: '0' } }),
    ] }));
    await act(async () => {
      await stale('a', after, before, { statHp: 4, statArmor: 1 });
      const store = getGameSync('g1');
      await store.send();
      expect(store.getSnapshot().queue.conflict).toBeDefined();
      await store.resolveConflict(false);
      await store.send();
    });
    expect(firestoreStore.get(GAME_PATH)?.characters).toMatchObject([{ data: { statHp: '8', statArmor: '0' } }]);
  });

  it('retains the paid result and band when a stale client changes advantage', async () => {
    const original = roll('r', { dice: [4, 4], mod: 0, total: 8 });
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a', { data: { statXp: '12' } })], diceRolls: [original] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const stale = result.current.logRoll;
    await act(async () => { await getGameSync('g1').burnRoll('a', 'r', 8, '7-9'); });
    await act(async () => {
      await syncWrite(stale({ ...original, mode: 'adv', dice: [4, 4, 5], dropped: 0, total: 9 }, '10+'));
    });
    expect(firestoreStore.get(GAME_PATH)).toMatchObject({
      diceRolls: [{ mode: 'adv', burned: true, mod: 1, total: 10, band: '10+' }],
      characters: [{ data: { statXp: '10' } }],
    });
  });

  it('accepts first edits to default provision, loyalty and supplies counters', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const patch = { inventoryUndefined: 1, inventorySmallUndefined: 1,
      playbookFeatures: { crewLoyalty: 1, animalLoyalty: 1, crewSuppliesUses: [1, 0, 0, 0, 0, 0] } };
    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', patch, {
        inventoryUndefined: 0, inventorySmallUndefined: 0,
        playbookFeatures: { crewLoyalty: 0, animalLoyalty: 0, crewSuppliesUses: [0, 0, 0, 0, 0, 0] },
      }));
    });
    expect(firestoreStore.get(GAME_PATH)?.characters).toMatchObject([{ data: patch }]);
  });

  it('does not add an orphan follower after another client removed the tab', async () => {
    const initial = { name: '', createdAt: 0, characters: [char('a', { data: { inserts: ['Followers'] } })] };
    firestoreStore.set(GAME_PATH, initial);
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const stale = result.current.updateCharacterData;
    const removed = { ...initial, characters: [char('a', { data: { inserts: [] } })] };
    act(() => firestoreStore.set(GAME_PATH, removed));
    await act(async () => {
      await stale('a', { playbookFeatures: { followers: [{ id: 'f1', name: 'New' }] } });
      await getGameSync('g1').send();
    });
    expect((await changeQueue('g1')).conflict).toBeDefined();
    expect(firestoreStore.get(GAME_PATH)).toEqual(removed);
  });

  it('checks character removal against the sheet shown when confirmation opened', async () => {
    const initial = { name: 'Test', createdAt: 0, characters: [char('a')] };
    firestoreStore.set(GAME_PATH, initial);
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const original = result.current.game!.characters[0];
    const newer = char('a', { name: 'Renamed' });
    act(() => firestoreStore.set(GAME_PATH, { ...initial, characters: [newer] }));
    await waitFor(() => expect(result.current.game?.characters[0].name).toBe('Renamed'));
    await act(async () => {
      await result.current.removeCharacter('a', original);
      await getGameSync('g1').send();
    });
    expect((await changeQueue('g1')).conflict?.label).toBe('Remove character');
    expect(firestoreStore.get(GAME_PATH)?.characters).toEqual([newer]);
  });

  it('accepts first edits to missing optional fields from the Steading NPC form', async () => {
    const npc = { id: 'n', name: 'Mara' };
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [], steading: { residents: [npc] } });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const before = { ...npc, notes: '', traits: [], occupation: '', pronouns: '', relationships: [] };
    const patch = { notes: 'Met today', traits: ['Brave'], occupation: 'Smith', pronouns: 'she' };
    await act(async () => {
      await syncWrite(result.current.updateSteading({ residents: [{ ...before, ...patch }] }, { residents: [before] }));
    });
    expect(firestoreStore.get(GAME_PATH)?.steading).toEqual({ residents: [{ ...npc, ...patch }] });
  });

  it('persists legacy improvement IDs before deletion shifts another row', async () => {
    const road = { title: 'Road', summary: '', requirements: '', effects: '', completed: false };
    const wall = { ...road, title: 'Wall', hidden: 42 };
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [], steading: { gmImprovements: [road, wall] } });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const [first, second] = result.current.game!.steading!.gmImprovements!;
    await act(async () => {
      await syncWrite(result.current.updateSteading({ gmImprovements: [], removedGmImprovementIds: [first.id] }));
    });
    await act(async () => {
      await syncWrite(result.current.updateSteading({ gmImprovements: [{ ...second, completed: true }] }));
    });
    expect(firestoreStore.get(GAME_PATH)?.steading).toEqual({
      gmImprovements: [{ ...wall, id: second.id, completed: true }],
    });
  });

  it('still preserves a real competing NPC notes edit for review', async () => {
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 0, characters: [], steading: { residents: [{ id: 'npc-1', name: 'Mara', notes: 'Other editor' }] } });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const before = { name: 'Mara', pronouns: '', occupation: '', tag: '', traits: [], relationships: [], notes: '' };
    await act(async () => {
      await result.current.updateCrewNpc('npc-1', before, { ...before, notes: 'My edit' });
      await getGameSync('g1').send();
    });
    expect((await changeQueue('g1')).conflict).toBeDefined();
    expect(result.current.game?.steading?.residents?.[0].notes).toBe('My edit');
    const stored = firestoreStore.get(GAME_PATH)?.steading as { residents: { notes: string }[] };
    expect(stored.residents[0].notes).toBe('Other editor');
  });
  it('edits missing optional NPC fields without false conflicts or saving untouched defaults', async () => {
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 0, characters: [], steading: { residents: [{ id: 'npc-1', name: 'Mara' }] } });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const before = { name: 'Mara', pronouns: '', occupation: '', tag: '', traits: [], relationships: [], notes: '' };
    await act(async () => { await syncWrite(result.current.updateCrewNpc('npc-1', before, { ...before, notes: 'Carries a lantern.', traits: ['brave'] })); });
    expect(result.current.game?.steading?.residents?.[0]).toMatchObject({ id: 'npc-1', notes: 'Carries a lantern.', traits: ['brave'] });
    const stored = firestoreStore.get(GAME_PATH)?.steading as { residents: Record<string, unknown>[] };
    expect(stored.residents[0]).not.toHaveProperty('pronouns');
    expect(stored.residents[0]).not.toHaveProperty('occupation');
  });
  it('creates and links a follower NPC in one durable batch without changing follower stats', async () => {
    const follower = { id: 'f-1', name: 'Mara', hp: '4', loyalty: 2 };
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 0,
      characters: [char('a', { data: { playbookFeatures: { followers: [follower] } } })],
      steading: { neighbors: [{ id: 'existing', name: 'Bryn' }] },
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.createFollowerNpc('a', follower, { id: 'new-npc', name: ' Mara ', notes: 'At the bridge' }); });
    const queue = await changeQueue('g1');
    expect(queue.pending).toHaveLength(1);
    expect(queue.pending[0].changes).toHaveLength(2);
    await act(async () => { await getGameSync('g1').send(); });
    expect(result.current.game?.steading?.residents?.[0]).toMatchObject({ id: 'new-npc', name: 'Mara', notes: 'At the bridge' });
    expect(result.current.game?.steading?.neighbors).toEqual([{ id: 'existing', name: 'Bryn' }]);
    expect(result.current.game?.characters[0].data?.playbookFeatures?.followers?.[0]).toMatchObject({ ...follower, npcId: 'new-npc' });
  });

  it('does not create an orphan NPC if its follower was removed before the batch commits', async () => {
    const follower = { id: 'f-1', name: 'Mara' };
    const initial = { name: 'Test', createdAt: 0,
      characters: [char('a', { data: { playbookFeatures: { followers: [follower] } } })],
    };
    firestoreStore.set(GAME_PATH, initial);
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.createFollowerNpc('a', follower, { id: 'new-npc', name: 'Mara' }); });
    await act(async () => {
      firestoreStore.set(GAME_PATH, { ...initial, characters: [char('a', { data: { playbookFeatures: { followers: [] } } })] });
      await getGameSync('g1').send();
    });
    expect((await changeQueue('g1')).conflict).toBeDefined();
    expect(firestoreStore.get(GAME_PATH)?.steading).toBeUndefined();
  });

  it('rejects creating an NPC for a missing or already linked follower', async () => {
    const follower = { id: 'f-1', npcId: 'existing' };
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 0,
      characters: [char('a', { data: { playbookFeatures: { followers: [follower] } } })],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await expect(result.current.createFollowerNpc('a', follower, { id: 'new-npc', name: 'Mara' })).rejects.toThrow('Unlink');
    await expect(result.current.createFollowerNpc('a', { id: 'missing' }, { id: 'new-npc', name: 'Mara' })).rejects.toThrow('no longer exists');
  });
  it('does not rerender game consumers for save-status-only changes', async () => {
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 5, characters: [char('a')] });
    const onRender = vi.fn();
    const GameConsumer = () => {
      useGame('g1');
      onRender();
      return null;
    };
    const { result } = renderHook(() => useSaveStatus(), {
      wrapper: ({ children }) => (
        <SaveStatusProvider>
          <GameConsumer />
          {children}
        </SaveStatusProvider>
      ),
    });
    await act(async () => {});
    onRender.mockClear();
    act(() => { result.current.reportSaveStart(); });
    act(() => { result.current.reportSaveSettled(true); });
    act(() => { result.current.reportDraft('test-field', true); });
    expect(result.current.status).toBe('saved');
    expect(onRender).not.toHaveBeenCalled();
  });

  it('loads and parses the seeded game', async () => {
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 5, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.game?.name).toBe('Test');
    expect(result.current.game?.characters).toHaveLength(1);
  });

  it('parseGameSession defaults a missing name to empty string rather than failing the parse (#171)', async () => {
    // A legacy/corrupt doc with no `name` must still load with its characters intact.
    firestoreStore.set(GAME_PATH, { createdAt: 5, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.game?.name).toBe('');
    expect(result.current.game?.characters).toHaveLength(1);
    expect(result.current.error).toBeNull();
  });

  it('reports the game as null (not an error) when the doc does not exist', async () => {
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.game).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('addCharacter appends without dropping existing characters', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { await syncWrite(result.current.addCharacter(char('b', { playbook: 'marshal' }))); });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('rejects competing additions of the same playbook under different IDs', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const add = result.current.addCharacter;
    act(() => { firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')] }); });
    await act(async () => { await expect(syncWrite(add(char('b')))).rejects.toThrow('playbook'); });
    expect(firestoreStore.get(GAME_PATH)?.characters).toEqual([char('a')]);
    expect(result.current.game?.characters).toHaveLength(1);
  });

  it.each(['duplicate', 'deleted'])('rejects a %s follower NPC link on commit', async (race) => {
    const followers = [{ id: 'f1', name: 'A' }, { id: 'f2', name: 'B' }];
    const residents = [{ id: 'r', name: 'R' }];
    const initial = { name: '', createdAt: 0, steading: { residents },
      characters: [char('a', { data: { playbookFeatures: { followers } } })] };
    firestoreStore.set(GAME_PATH, initial);
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const update = result.current.updateCharacterData;
    const shared = race === 'deleted' ? { ...initial, steading: { residents: [] } } : {
      ...initial, characters: [char('a', { data: { playbookFeatures: {
        followers: [followers[0], { ...followers[1], npcId: 'r' }],
      } } })],
    };
    act(() => { firestoreStore.set(GAME_PATH, shared); });
    await act(async () => {
      await expect(syncWrite(update('a', { playbookFeatures: {
        followers: [{ ...followers[0], npcId: 'r' }, followers[1]],
      } }))).rejects.toThrow(race === 'deleted' ? 'no longer exists' : 'already linked');
    });
    expect(firestoreStore.get(GAME_PATH)).toEqual(shared);
  });

  it('addCharacter does not duplicate a character on a repeat add (#186)', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // A double-tap or post-network-blip retry adds the same id twice.
    await act(async () => { await syncWrite(result.current.addCharacter(char('a'))); });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored.map((c) => c.id)).toEqual(['a']);
  });

  it('removeCharacter deletes only the target and preserves the rest', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a'), char('b'), char('c')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { await syncWrite(result.current.removeCharacter('b')); });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored.map((c) => c.id)).toEqual(['a', 'c']);
  });

  it('reorderCharacters reorders with no lost or duplicated characters', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a'), char('b'), char('c')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.reorderCharacters([char('c'), char('a'), char('b')]));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored.map((c) => c.id)).toEqual(['c', 'a', 'b']);
    expect(stored).toHaveLength(3);
  });

  it('reviews a competing drag and rebases only after explicit approval', async () => {
    const original = [char('a'), char('b'), char('c')];
    const shared = [original[0], original[2], original[1]];
    const mine = [original[1], original[0], original[2]];
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: shared });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await expect(syncWrite(result.current.reorderCharacters(mine, original))).rejects.toThrow('order changed');
    });
    expect(firestoreStore.get(GAME_PATH)?.characters).toEqual(shared);
    const store = getGameSync('g1');
    await act(async () => { await store.resolveConflict(true); await store.send(); });
    expect(firestoreStore.get(GAME_PATH)?.characters).toEqual(mine);
  });

  it('reorderCharacters drops ids that no longer exist rather than inserting undefined', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a'), char('b')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // A stale client reorders against a character that was concurrently removed.
    await act(async () => {
      await syncWrite(result.current.reorderCharacters([char('b'), char('ghost'), char('a')]));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored.map((c) => c.id)).toEqual(['b', 'a']);
    expect(stored.every(Boolean)).toBe(true);
  });

  it('reorderCharacters appends a character concurrently added by another player (#240)', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a'), char('b')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // The doc gains 'c' after this client's drag started, so its stale `ids` list
    // only knows about 'a' and 'b'.
    await act(async () => {
      firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a'), char('b'), char('c')] });
    });

    await act(async () => {
      await syncWrite(result.current.reorderCharacters([char('b'), char('a')]));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored.map((c) => c.id)).toEqual(['b', 'a', 'c']);
  });

  it('updateCharacterData merges playbookFeatures instead of clobbering sibling keys (#171)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a', { data: { playbookFeatures: { keep: true, old: 1 } } } as Partial<Character>)],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // A patch built from a stale snapshot only carries the key the user changed.
    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', { playbookFeatures: { old: 2 } as never }));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Array<{ id: string; data?: { playbookFeatures?: Record<string, unknown> } }>;
    // The concurrently-written `keep` key survives the merge.
    expect(stored[0].data?.playbookFeatures).toEqual({ keep: true, old: 2 });
  });

  it('updateCharacterData deletes a playbookFeatures key via deleteFeatureKeys (#241)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a', { data: { playbookFeatures: { followers: [{ id: 'f1' }], keep: true } } } as Partial<Character>)],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Omitting `followers` from playbookFeatures is not enough — the merge is additive
    // and would let the freshly-read doc's `followers` value survive. deleteFeatureKeys
    // is the explicit sentinel that actually removes it.
    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', { deleteFeatureKeys: ['followers'] } as never));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Array<{ id: string; data?: { playbookFeatures?: Record<string, unknown>; deleteFeatureKeys?: unknown } }>;
    expect(stored[0].data?.playbookFeatures).toEqual({ keep: true });
    expect(stored[0].data?.deleteFeatureKeys).toBeUndefined();
  });

  it('unchecks a Potential for Greatness item without undoing a concurrent mark', async () => {
    const move = 'wbh-potential-for-greatness';
    const original = { typeMoveCheckListLevels: { [move]: { 'pfg-stat-1': 1 } } };
    const data = { typeMoveCheckListLevels: { [move]: { 'pfg-stat-1': 1, 'pfg-stat-2': 2 } } };
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0, characters: [char('a', { playbook: 'would-be-hero', data })],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', { typeMoveCheckListLevels: { [move]: {} } }, original));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored[0].data?.typeMoveCheckListLevels?.[move]).toEqual({ 'pfg-stat-2': 2 });
  });

  it('updateCharacterData merges typeMoves instead of clobbering sibling keys (#244)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a', { data: { typeMoves: { keep: true, old: false } } } as Partial<Character>)],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // A patch built from a stale snapshot only carries the move the user toggled.
    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', { typeMoves: { old: true } } as never));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Array<{ id: string; data?: { typeMoves?: Record<string, unknown> } }>;
    // The concurrently-written `keep` key survives the merge.
    expect(stored[0].data?.typeMoves).toEqual({ keep: true, old: true });
  });

  it('updateCharacterData id-merges arcanaMinor so a concurrently-added entry survives (#244)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a', { data: { arcanaMinor: [{ id: 'm1', requirementsChecked: {} }] } } as Partial<Character>)],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Another client concurrently adds a second entry the first client's stale
    // snapshot never saw.
    await act(async () => {
      firestoreStore.set(GAME_PATH, {
        name: '', createdAt: 0,
        characters: [char('a', { data: { arcanaMinor: [
          { id: 'm1', requirementsChecked: {} },
          { id: 'm2', requirementsChecked: {} },
        ] } } as Partial<Character>)],
      });
    });

    // The first client's save only carries its own (still stale) view: an edit to m1.
    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', {
        arcanaMinor: [{ id: 'm1', requirementsChecked: { req1: true } }],
      } as never));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Array<{ id: string; data?: { arcanaMinor?: Array<{ id: string }> } }>;
    const ids = stored[0].data?.arcanaMinor?.map((e) => e.id);
    expect(ids).toContain('m1');
    expect(ids).toContain('m2');
  });

  it('updateCharacterData does not delete an arcanaMinor entry merely omitted from the patch (#244)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a', { data: { arcanaMinor: [
        { id: 'm1', requirementsChecked: {} },
        { id: 'm2', requirementsChecked: {} },
      ] } } as Partial<Character>)],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // A patch that only names m1 is ambiguous — it could mean "m2 was removed"
    // or "this client just hasn't touched m2". Without the removal sentinel it
    // must NOT be treated as deletion.
    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', {
        arcanaMinor: [{ id: 'm1', requirementsChecked: { req1: true } }],
      } as never));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Array<{ id: string; data?: { arcanaMinor?: Array<{ id: string }> } }>;
    expect(stored[0].data?.arcanaMinor?.map((e) => e.id)).toContain('m2');
  });

  it('updateCharacterData removes an arcanaMinor entry via removedArcanaMinorIds (#244)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a', { data: { arcanaMinor: [
        { id: 'm1', requirementsChecked: {} },
        { id: 'm2', requirementsChecked: {} },
      ] } } as Partial<Character>)],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', {
        arcanaMinor: [{ id: 'm1', requirementsChecked: {} }],
        removedArcanaMinorIds: ['m2'],
      } as never));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Array<{ id: string; data?: { arcanaMinor?: Array<{ id: string }>; removedArcanaMinorIds?: unknown } }>;
    expect(stored[0].data?.arcanaMinor?.map((e) => e.id)).toEqual(['m1']);
    expect(stored[0].data?.removedArcanaMinorIds).toBeUndefined();
  });

  it('updateCharacterData leaves other characters untouched', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a'), char('b', { name: 'Keep Me' })],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', { notes: 'hi' } as never));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    expect(stored.find((c) => c.id === 'b')?.name).toBe('Keep Me');
  });

  it('updateCharacterData strips undefined keys that parseCharacterData fills on read (#268)', async () => {
    // parseCharacterData fills every unrecognized/absent optional CharacterData field with
    // `undefined` explicitly (see useGame.ts), so a character read back from a doc with only a
    // couple of fields set still round-trips the rest as `undefined` on write. The real Firestore
    // SDK rejects a write outright the moment any value anywhere in the payload is `undefined` —
    // this mock doesn't enforce that (see firestoreMock.ts), so assert on the written shape directly.
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0,
      characters: [char('a', { data: { statHp: '18' } as never })],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateCharacterData('a', { statHp: '20' }));
    });
    const stored = firestoreStore.get(GAME_PATH)!.characters as Character[];
    const data = stored.find((c) => c.id === 'a')?.data as Record<string, unknown>;
    expect(data.statHp).toBe('20');
    expect(Object.values(data).some((v) => v === undefined)).toBe(false);
  });

  it('updateSteading writes dotted improvement keys and never writes undefined array fields', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [], steading: {} });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateSteading({
        improvements: { wall: true },
        // NPC array with an optional undefined field — must be stripped before write.
        residents: [{ id: 'n1', name: 'Mara', pronouns: undefined }] as never,
      }));
    });
    const steading = firestoreStore.get(GAME_PATH)!.steading as {
      improvements?: Record<string, boolean>;
      residents?: Array<Record<string, unknown>>;
    };
    expect(steading.improvements).toEqual({ wall: true });
    expect(steading.residents?.[0]).toEqual({ id: 'n1', name: 'Mara' });
    expect('pronouns' in (steading.residents![0])).toBe(false);
  });

  it('updateSteading id-merges residents so a concurrently-added NPC survives (#244)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0, characters: [],
      steading: { residents: [{ id: 'n1', name: 'Mara' }] },
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // The GM concurrently adds a second resident the player's stale snapshot never saw.
    await act(async () => {
      firestoreStore.set(GAME_PATH, {
        name: '', createdAt: 0, characters: [],
        steading: { residents: [{ id: 'n1', name: 'Mara' }, { id: 'n2', name: 'Boro' }] },
      });
    });

    // The player's save only carries their own (still stale) view: a rename of n1.
    await act(async () => {
      await syncWrite(result.current.updateSteading({ residents: [{ id: 'n1', name: 'Mara the Wise' }] as never }));
    });
    const steading = firestoreStore.get(GAME_PATH)!.steading as { residents?: Array<{ id: string; name: string }> };
    const byId = new Map(steading.residents?.map((r) => [r.id, r.name]));
    expect(byId.get('n1')).toBe('Mara the Wise');
    expect(byId.get('n2')).toBe('Boro');
  });

  it('updateSteading removes a resident via removedResidentIds (#244)', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0, characters: [],
      steading: { residents: [{ id: 'n1', name: 'Mara' }, { id: 'n2', name: 'Boro' }] },
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateSteading({
        residents: [{ id: 'n1', name: 'Mara' }] as never,
        removedResidentIds: ['n2'],
      }));
    });
    const steading = firestoreStore.get(GAME_PATH)!.steading as { residents?: Array<{ id: string }> };
    expect(steading.residents?.map((r) => r.id)).toEqual(['n1']);
  });

  it('updateSteading persists removedFixedItems and reads it back (#289)', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [], steading: {} });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateSteading({ removedFixedItems: ['Village militia'] }));
    });
    const steading = firestoreStore.get(GAME_PATH)!.steading as { removedFixedItems?: string[] };
    expect(steading.removedFixedItems).toEqual(['Village militia']);
    expect(result.current.game?.steading?.removedFixedItems).toEqual(['Village militia']);
  });

  it('updateSteading unions removedFixedItems so a concurrent removal from a sibling section survives (#289)', async () => {
    // Simulates the Fortifications section removing an item from its own stale local copy
    // of the shared removedFixedItems field, after the Resources section already persisted
    // its own removal — the two writes must not clobber each other.
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0, characters: [],
      steading: { removedFixedItems: ['Farming (beans, potatoes, oats, barley)'] },
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateSteading({ removedFixedItems: ['Village militia'] }));
    });
    const steading = firestoreStore.get(GAME_PATH)!.steading as { removedFixedItems?: string[] };
    expect(steading.removedFixedItems).toEqual(
      expect.arrayContaining(['Farming (beans, potatoes, oats, barley)', 'Village militia']),
    );
    expect(steading.removedFixedItems).toHaveLength(2);
  });

  it('updateSteading id-merges gmImprovements so a concurrently-added slot survives, and removes via removedGmImprovementIds (#244)', async () => {
    const gi1 = { id: 'g1', title: 'Wall', summary: '', requirements: '', effects: '', completed: false };
    const gi2 = { id: 'g2', title: 'Well', summary: '', requirements: '', effects: '', completed: false };
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0, characters: [],
      steading: { gmImprovements: [gi1] },
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // The GM concurrently adds a second slot the player's stale snapshot never saw.
    await act(async () => {
      firestoreStore.set(GAME_PATH, {
        name: '', createdAt: 0, characters: [],
        steading: { gmImprovements: [gi1, gi2] },
      });
    });

    await act(async () => {
      await syncWrite(result.current.updateSteading({
        gmImprovements: [{ ...gi1, completed: true }] as never,
      }));
    });
    let steading = firestoreStore.get(GAME_PATH)!.steading as { gmImprovements?: Array<{ id: string; completed: boolean }> };
    let byId = new Map(steading.gmImprovements?.map((g) => [g.id, g.completed]));
    expect(byId.get('g1')).toBe(true);
    expect(byId.has('g2')).toBe(true);

    await act(async () => {
      await syncWrite(result.current.updateSteading({
        gmImprovements: [{ ...gi1, completed: true }] as never,
        removedGmImprovementIds: ['g2'],
      }));
    });
    steading = firestoreStore.get(GAME_PATH)!.steading as { gmImprovements?: Array<{ id: string; completed: boolean }> };
    byId = new Map(steading.gmImprovements?.map((g) => [g.id, g.completed]));
    expect(byId.has('g2')).toBe(false);
  });

  it('rejects a new edit when the loaded game has been deleted (#210)', async () => {
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // The doc vanishes (e.g. concurrent delete) so the next write throws.
    await act(async () => { firestoreStore.delete(GAME_PATH); });

    await act(async () => {
      // Direct save paths only have .finally(); reportSave must surface the
      // failure itself so it isn't silent. It also rethrows, so callers that
      // retry (the debounce hook) still see the rejection.
      await expect(syncWrite(result.current.updateGameName('New Name'))).rejects.toThrow();
    });

    expect(result.current.game).toBeNull();
  });

  it('rejects character edits when the game is gone (#254)', async () => {
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // The doc is deleted mid-session; a transaction-backed write must fail loud
    // rather than resolve, so reportSave doesn't flag "Saved." for a no-op.
    await act(async () => { firestoreStore.delete(GAME_PATH); });

    await act(async () => {
      await expect(syncWrite(result.current.updateCharacterName('a', 'Renamed'))).rejects.toThrow();
    });
    expect(result.current.game).toBeNull();
  });

  it('surfaces the invalid-write message when a write hits invalid-argument (#254, #268)', async () => {
    firestoreStore.set(GAME_PATH, { name: 'Test', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // invalid-argument covers both an over-1MiB write and a malformed value (e.g. `undefined`
    // left in the payload by a bug) — the message can't assume which one this is (see
    // INVALID_WRITE_MESSAGE), so this only asserts the code maps to that shared message.
    const { runTransaction } = await import('firebase/firestore');
    (runTransaction as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('maximum size'), { code: 'invalid-argument' }),
    );

    await act(async () => {
      await expect(syncWrite(result.current.updateGameName('New Name'))).rejects.toThrow();
    });
    expect(getGameSync('g1').getSnapshot().queue.error).toBe(INVALID_WRITE_MESSAGE);
  });

  it('updateSteading validates debility booleans pass through as written', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [], steading: {} });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateSteading({ defenses: 3 }));
    });
    expect((firestoreStore.get(GAME_PATH)!.steading as { defenses?: number }).defenses).toBe(3);
  });

  it('updateSteading strips undefined keys from a plain-object patch like debilities (#278)', async () => {
    // parseDebilities always fills untouched keys with `undefined` (see useGame.ts),
    // so toggling one debility on then off round-trips the others as `undefined` —
    // the real Firestore SDK rejects `undefined` field values outright.
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [], steading: {} });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await syncWrite(result.current.updateSteading({
        debilities: { diminished: false, lacking: undefined, malcontent: undefined } as never,
      }));
    });
    const steading = firestoreStore.get(GAME_PATH)!.steading as { debilities?: Record<string, unknown> };
    expect(steading.debilities).toEqual({ diminished: false });
    expect('lacking' in steading.debilities!).toBe(false);
    expect('malcontent' in steading.debilities!).toBe(false);
  });

  it('logRoll round-trips the resource a roll was made against (#302)', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // A resource roll carries stat 'nothing', so the resource name is the only thing that tells
    // the shared log what the modifier stood for — it has to survive the write and the read back.
    await act(async () => {
      await syncWrite(result.current.logRoll(roll('r1', { stat: 'nothing', resource: 'Prosperity', mod: 2 })));
    });

    await waitFor(() => expect(result.current.game?.diceRolls).toHaveLength(1));
    expect(result.current.game!.diceRolls![0]).toMatchObject({ stat: 'nothing', resource: 'Prosperity' });
  });

  it('logRoll omits `resource` entirely for a stat roll rather than writing undefined (#302)', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // CharacterPlaybook always maps `resource: report.resource`, which is undefined for a stat
    // roll — real Firestore rejects the whole write if that key survives to the payload.
    await act(async () => {
      await syncWrite(result.current.logRoll({ ...roll('r1'), resource: undefined }));
    });

    const stored = firestoreStore.get(GAME_PATH)!.diceRolls as Record<string, unknown>[];
    expect('resource' in stored[0]).toBe(false);
    expect(result.current.game!.diceRolls![0].resource).toBeUndefined();
  });

  it('logRoll keeps a roll another player logged concurrently, oldest-first', async () => {
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')] });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Another client's roll lands in the doc after this client's snapshot was taken.
    await act(async () => {
      firestoreStore.set(GAME_PATH, {
        name: '', createdAt: 0, characters: [char('a')],
        diceRolls: [roll('theirs', { createdAt: 5 })],
      });
    });

    await act(async () => { await syncWrite(result.current.logRoll(roll('mine', { createdAt: 9 }))); });

    const stored = firestoreStore.get(GAME_PATH)!.diceRolls as LoggedRoll[];
    expect(stored.map((r) => r.id)).toEqual(['theirs', 'mine']);
  });

  it.each([99, -1000])('logRoll keeps a new roll stamped %i even with a full log', async (createdAt) => {
    const full = Array.from({ length: 50 }, (_, i) => roll(`r${i}`, { createdAt: i }));
    firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [char('a')], diceRolls: full });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { await syncWrite(result.current.logRoll(roll('newest', { createdAt }))); });

    const stored = firestoreStore.get(GAME_PATH)!.diceRolls as LoggedRoll[];
    expect(stored).toHaveLength(50);
    expect(stored[0].id).toBe('r1');
    expect(stored[49].id).toBe('newest');
  });

  it('drops a malformed persisted roll instead of failing the whole game parse', async () => {
    firestoreStore.set(GAME_PATH, {
      name: '', createdAt: 0, characters: [char('a')],
      diceRolls: [
        roll('good'),
        { ...roll('bad-stat'), stat: 'LUCK' },
        { ...roll('bad-dice'), dice: ['four'] },
        // A resource that isn't a string is ignored rather than rendered as "+42".
        { ...roll('bad-resource'), stat: 'nothing', resource: 42 },
      ],
    });
    const { result } = renderGame();
    await waitFor(() => expect(result.current.loading).toBe(false));

    const rolls = result.current.game!.diceRolls!;
    expect(rolls.map((r) => r.id)).toEqual(['good', 'bad-resource']);
    expect(rolls[1].resource).toBeUndefined();
  });

  describe('shared notes', () => {
    const locks = () => firestoreStore.get(GAME_PATH)!.notesLocks as Record<string, NotesLock | null> | undefined;
    const notes = () => firestoreStore.get(GAME_PATH)!.notes as Record<string, string> | undefined;

    const loaded = async (seed: Record<string, unknown> = {}) => {
      firestoreStore.set(GAME_PATH, { name: '', createdAt: 0, characters: [], ...seed });
      const { result } = renderGame();
      await waitFor(() => expect(result.current.loading).toBe(false));
      return result;
    };

    it('claimNotesLock takes a free lock for this tab', async () => {
      const result = await loaded();
      let claimed = false;
      await act(async () => { claimed = await result.current.claimNotesLock('gm'); });
      expect(claimed).toBe(true);
      expect(locks()?.gm?.clientId).toBe(NOTES_CLIENT_ID);
    });

    it("claimNotesLock refuses another tab's fresh lock and leaves it untouched", async () => {
      const theirs = { clientId: 'other-tab', at: Date.now() };
      const result = await loaded({ notesLocks: { gm: theirs } });
      let claimed = true;
      await act(async () => { claimed = await result.current.claimNotesLock('gm'); });
      expect(claimed).toBe(false);
      expect(locks()?.gm).toEqual(theirs);
    });

    it.each([-300000, 300000])('expires an unchanged lock locally with clock skew %i', async (skew) => {
      const result = await loaded({ notesLocks: { gm: { clientId: 'other-tab', at: Date.now() + skew } } });
      const clock = vi.spyOn(performance, 'now');
      try {
        await act(async () => { expect(await result.current.claimNotesLock('gm')).toBe(false); });
        clock.mockReturnValue(performance.now() + NOTES_STALE_MS + 1);
        await act(async () => { expect(await result.current.claimNotesLock('gm')).toBe(true); });
        expect(locks()?.gm?.clientId).toBe(NOTES_CLIENT_ID);
      } finally { clock.mockRestore(); }
    });

    it('locks are per key', async () => {
      const result = await loaded({ notesLocks: { gm: { clientId: 'other-tab', at: Date.now() } } });
      let claimed = false;
      await act(async () => { claimed = await result.current.claimNotesLock('steading'); });
      expect(claimed).toBe(true);
      expect(locks()?.gm?.clientId).toBe('other-tab');
    });

    it('refreshNotesLock re-stamps only a lock this tab holds', async () => {
      const result = await loaded({ notesLocks: { gm: { clientId: NOTES_CLIENT_ID, at: 1 }, steading: { clientId: 'other-tab', at: 1 } } });
      await act(async () => {
        await result.current.claimNotesLock('gm');
        await result.current.refreshNotesLock('gm');
        await result.current.refreshNotesLock('steading');
        await result.current.refreshNotesLock('missing');
      });
      expect(locks()?.gm?.at).toBeGreaterThan(1);
      expect(locks()?.steading?.at).toBe(1);
      expect(locks()?.missing).toBeUndefined();
    });

    it('releaseNotesLock saves the content and clears this tab\'s lock in one write', async () => {
      const result = await loaded({ notes: { steading: '<p>keep</p>' }, notesLocks: { gm: { clientId: NOTES_CLIENT_ID, at: 1 } } });
      await act(async () => { await result.current.claimNotesLock('gm'); });
      await act(async () => { await syncWrite(result.current.releaseNotesLock('gm', '<p>hello</p>')); });
      expect(notes()).toEqual({ steading: '<p>keep</p>', gm: '<p>hello</p>' });
      expect(locks()?.gm).toBeNull();
      await waitFor(() => expect(result.current.game?.notesLocks?.gm).toBeUndefined());
      expect(result.current.game?.notes?.gm).toBe('<p>hello</p>');
    });

    it('preserves the draft and refuses to overwrite a newer notes holder', async () => {
      const theirs = { clientId: 'other-tab', token: 'new-hold', at: Date.now() };
      const result = await loaded({ notesLocks: { gm: theirs } });
      await act(async () => { await expect(syncWrite(result.current.releaseNotesLock('gm', '<p>mine</p>'))).rejects.toThrow(); });
      expect(notes()?.gm).toBeUndefined();
      expect(getGameSync('g1').getSnapshot().queue.conflict?.changes[0].after).toBe('<p>mine</p>');
      expect(locks()?.gm).toEqual(theirs);
    });

    it('updateNotes writes one key without touching the others', async () => {
      const result = await loaded({ notes: { gm: '<p>gm</p>' } });
      await act(async () => { await syncWrite(result.current.updateNotes('char-1', '<p>char</p>')); });
      expect(notes()).toEqual({ gm: '<p>gm</p>', 'char-1': '<p>char</p>' });
    });

    it('rejects a release when the game has disappeared', async () => {
      const result = await loaded();
      await act(async () => { firestoreStore.delete(GAME_PATH); });
      await act(async () => {
        await expect(syncWrite(result.current.releaseNotesLock('gm', '<p>x</p>'))).rejects.toThrow();
      });
      expect(result.current.game).toBeNull();
    });

    it('drops malformed notes and locks when parsing', async () => {
      const result = await loaded({
        notes: { gm: '<p>ok</p>', steading: 42 },
        notesLocks: { gm: { clientId: 'x', at: 1 }, steading: { clientId: 'x' }, other: null },
      });
      expect(result.current.game?.notes).toEqual({ gm: '<p>ok</p>' });
      expect(result.current.game?.notesLocks).toEqual({ gm: { clientId: 'x', at: 1 } });
    });
  });
});
