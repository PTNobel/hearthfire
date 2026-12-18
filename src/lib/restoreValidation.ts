import { parseCharacters, parseDiceRolls, restoredLevel } from './gameParsing';
import { isPlainObject } from './typeGuards';

// Validate before replacing the game. Use the sheet reader's rules for known records
// and keep the original objects, including fields written by newer clients.
export const restoreProblem = (game: unknown): string | undefined => {
  if (!isPlainObject(game)) return 'Expected a game document.';
  if (typeof game.name !== 'string' || !Number.isFinite(game.createdAt)) return 'Invalid game name or creation date.';
  if (!Array.isArray(game.characters) || game.characters.length > 20) return 'Expected a character list with at most 20 entries.';
  if (game.diceRolls !== undefined && !Array.isArray(game.diceRolls)) return 'Expected a list of dice rolls.';

  const playbooks = new Set<string>();
  for (const [kind, entries] of [['character', game.characters], ['roll', game.diceRolls ?? []]] as const) {
    const ids = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      const label = `${kind} ${index + 1}`;
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) return `Invalid ${label}: missing ID.`;
      if (ids.has(entry.id)) return `Invalid ${label}: duplicate ID.`;
      ids.add(entry.id);
      if (kind === 'character') {
        if (!parseCharacters({ characters: [entry] }).length || restoredLevel(entry.level) === undefined ||
            (entry.data != null && !isPlainObject(entry.data))) {
          return `Invalid ${label}: check name, playbook, level and sheet data.`;
        }
        const playbook = String(entry.playbook);
        if (playbooks.has(playbook)) return `Invalid ${label}: duplicate playbook.`;
        playbooks.add(playbook);
      } else if (!parseDiceRolls([entry])?.length) {
        return `Invalid ${label}: check dice and roll fields.`;
      }
    }
  }
  return undefined;
};
