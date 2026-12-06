import { useCallback, useRef } from 'react';
import { useOptimisticField } from '@/hooks/useOptimisticField';
import { useUndoToast } from '@/hooks/useUndoToast';
import type { SteadingData } from '@/types';

export const useRemovedFixedItems = (removed: string[] | undefined, onSave: (patch: Partial<SteadingData>, base?: Partial<SteadingData>) => Promise<void>) => {
  const base = useRef(removed);
  const { value: localRemovedFixed, save } = useOptimisticField<string[] | undefined, [patch: Partial<SteadingData>]>(
    removed, (_next, patch) => onSave(patch, { removedFixedItems: base.current }),
    undefined, undefined, base,
  );
  const undoToast = useUndoToast();
  const handleRemoveFixed = useCallback((label: string) => {
    save((current) => [...new Set([...(current ?? []), label])], { removedFixedItems: [label] });
    undoToast(`Removed ${label}`, () => {
      save((current) => (current ?? []).filter((item) => item !== label), { restoredFixedItems: [label] });
    });
  }, [save, undoToast]);
  return { localRemovedFixed, handleRemoveFixed };
};
