import type { CharacterData } from '@/types';

export const BURN_BRIGHTLY_COST = 2;

// Burn Brightly: after any roll, spend 2 XP to add +1 (max +1 per roll). It opens up once the character has the XP to
// Level Up, 6 + twice their level (Book 1, pp. 74-75, 231, 528). The Would-be Hero's Driven background always has it (p. 137).
export const canBurnBrightly = (data: CharacterData | undefined): boolean => {
  const xp = Number(data?.statXp);
  if (!Number.isSafeInteger(xp) || xp < BURN_BRIGHTLY_COST) return false;
  // The Wider World, p. 571: the Redwood Effigy's first consequence ends it.
  if (data?.arcanaMajor?.some((a) => a.id === 'redwood-effigy' && a.consequencesMarked?.['effigy-c1'])) return false;
  if (data?.background === 'driven') return true;
  const level = parseInt(data?.statLevel ?? '', 10);
  return !isNaN(level) && xp >= 6 + 2 * level;
};

// For the XP payment's transaction: re-checks eligibility against the freshly read sheet, so a stale tab can't burn.
export const requireBurnBrightly = (data: CharacterData): void => {
  if (!canBurnBrightly(data)) throw new Error('Not enough XP to Burn Brightly.');
};
