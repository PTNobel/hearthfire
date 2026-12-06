import { describe, it, expect } from 'vitest';
import { parseCharacters, parseDiceRolls, parseSteading } from '../gameParsing';

const base = {
  id: 'r1',
  characterId: 'gm',
  characterName: 'GM',
  moveName: '',
  stat: 'nothing',
  dice: [],
  mod: 0,
  total: 9,
  mode: 'normal',
  band: null,
  createdAt: 1,
};

describe('parseDiceRolls', () => {
  it('keeps notation and breakdown on free-form rolls', () => {
    const [roll] = parseDiceRolls([{ ...base, notation: '2d6+1', breakdown: '[4, 4] + 1' }]) ?? [];
    expect(roll.notation).toBe('2d6+1');
    expect(roll.breakdown).toBe('[4, 4] + 1');
  });

  it('keeps the Burn Brightly flag only when it is true', () => {
    expect(parseDiceRolls([{ ...base, burned: true }])?.[0]).toHaveProperty('burned', true);
    expect(parseDiceRolls([{ ...base, burned: false }])?.[0]).not.toHaveProperty('burned');
    expect(parseDiceRolls([base])?.[0]).not.toHaveProperty('burned');
  });

  it('leaves them off legacy move rolls', () => {
    const [roll] = parseDiceRolls([base]) ?? [];
    expect(roll).not.toHaveProperty('notation');
    expect(roll).not.toHaveProperty('breakdown');
  });
});


describe('NPC individual Tags', () => {
  it('parses Tags independently of traits and notes, including a deliberately cleared Tag', () => {
    const residents = parseSteading({ residents: [
      { id: 'a', name: 'Alda', tag: 'rookie', traits: ['bald'], notes: 'Green cloak.' },
      { id: 'b', name: 'Bram', tag: '', traits: ['rookie'] },
      { id: 'c', name: 'Cora', tag: 123 },
      { id: 'd', name: 'Dara' },
    ] })?.residents;
    expect(residents?.[0]).toMatchObject({ tag: 'rookie', traits: ['bald'], notes: 'Green cloak.' });
    expect(residents?.[1]).toMatchObject({ tag: '', traits: ['rookie'] });
    expect(residents?.[2].tag).toBeUndefined();
    expect(residents?.[3].tag).toBeUndefined();
  });
});

describe('Harnessing the Stream boxes saved before it was split', () => {
  const OLD = 'harnessing-the-stream__req__b1i0__0';
  const UPHILL = 'harnessing-the-stream__req__b1iuphill__0';
  const AQUEDUCTS = 'harnessing-the-stream__req__b1i1__0';
  const RESERVOIR = 'harnessing-the-stream__req__b1ireservoir__0';

  it('counts the old tick for both new boxes, and leaves the aqueduct box alone', () => {
    expect(parseSteading({ improvements: { [OLD]: true, [AQUEDUCTS]: false } })?.improvements).toEqual({
      [OLD]: true,
      [AQUEDUCTS]: false,
      [UPHILL]: true,
      [RESERVOIR]: true,
    });
  });

  it('keeps a box the GM has since cleared', () => {
    expect(parseSteading({ improvements: { [OLD]: true, [RESERVOIR]: false, [UPHILL]: true } })?.improvements).toEqual({
      [OLD]: true,
      [RESERVOIR]: false,
      [UPHILL]: true,
    });
  });

  it('adds nothing when the old box was never ticked, or only the new uphill box is', () => {
    expect(parseSteading({ improvements: { [AQUEDUCTS]: true } })?.improvements).toEqual({ [AQUEDUCTS]: true });
    expect(parseSteading({ improvements: { [UPHILL]: true } })?.improvements).toEqual({ [UPHILL]: true });
  });
});

it('reads a legacy character level saved as text', () => {
  expect(parseCharacters({ characters: [{ id: 'a', playbook: 'heavy', name: '', level: '6' }] })[0].level).toBe(6);
});
