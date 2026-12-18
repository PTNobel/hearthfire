import { MAJOR_ARCANA } from '@/lib/arcana/major';
import { knownArcanumMoves } from './Arcana/useArcanumGating';
import { GHOST_MOVES, POLTERGEIST_MOVE, REVENANT_MOVES, THRALL_MARK_DEFINITIONS, THRALL_MOVES } from '@/lib/moves/inserts';
import { LIGHTBEARER_INVOCATIONS } from '@/lib/moves/lightbearerInvocations';
import { resolvePlaybookFeatures } from '@/lib/resolvePlaybookFeatures';
import type { CharacterData, MoveDefinition, PlaybookType } from '@/types';

export const customMoveDefinition = ({ id, name, text }: NonNullable<CharacterData['customMoves']>[number]): MoveDefinition => ({
  id,
  name,
  body: text.split('\n').filter((line) => line.trim() !== '').map((line) => ({ kind: 'para', text: line })),
});

// These moves live on other tabs. Only include grants and choices the character still has.
export const extraKnownMoves = (playbook: PlaybookType, data?: CharacterData): MoveDefinition[] => {
  const features = resolvePlaybookFeatures(data);
  const moves: MoveDefinition[] = [];
  if (playbook === 'lightbearer') {
    moves.push(...LIGHTBEARER_INVOCATIONS.filter((m) => features.lightbearerInvocations?.[m.id]));
  }
  if (data?.inserts?.includes('Revenant')) moves.push(...REVENANT_MOVES);
  if (data?.inserts?.includes('Ghost')) {
    moves.push(...GHOST_MOVES);
    if (features.ghostConsequences?.poltergeist) moves.push(POLTERGEIST_MOVE);
  }
  if (data?.inserts?.includes('Thrall')) {
    moves.push(...THRALL_MOVES, ...THRALL_MARK_DEFINITIONS.filter((m) =>
      features.thrallMarksGained?.[m.id] && !features.thrallMarksCrossedOff?.[m.id]));
  }
  for (const entry of data?.arcanaMajor ?? []) {
    const arcanum = MAJOR_ARCANA.find((a) => a.id === entry.id);
    if (arcanum) moves.push(...knownArcanumMoves(arcanum, entry));
  }
  return moves;
};
