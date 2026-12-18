import { useState, useCallback } from 'react';
import { useFirestoreSync } from '@/hooks/useFirestoreSync';
import { useGameSyncOptional } from '@/components/app/SaveStatus/GameSyncContext';
import { useLatest } from '@/hooks/useLatest';
import { useToast } from '@/components/app';
import type { PlaybookFeatures } from '@/types';

export const useTrackedField = (
  initialValue: string,
  fieldKey: keyof PlaybookFeatures,
  saveDebounced: (patch: Partial<PlaybookFeatures>, onError?: (err: unknown) => void) => void,
  flushDebounce: (patch: Partial<PlaybookFeatures>, base?: Partial<PlaybookFeatures>) => Promise<void>,
  errorMsg = 'Failed to save.',
) => {
  const { addToast } = useToast();
  const [value, setValue] = useState(initialValue);
  const valueRef = useLatest(value);
  const durable = !!useGameSyncOptional();
  useFirestoreSync(initialValue, setValue);
  // Every hand-rolled version of these two handlers toasts on failure; this hook
  // used to be the one place that swallowed it, so a failed crew/companion write
  // looked identical to a successful one.
  const onErrorRef = useLatest(() => addToast(errorMsg, 'error'));
  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setValue(val);
    saveDebounced({ [fieldKey]: val }, () => onErrorRef.current());
  }, [fieldKey, saveDebounced, onErrorRef]);
  const handleBlur = useCallback(() => {
    // Every change is already queued. Blurring an old input must never
    // resubmit its text against a newer server snapshot.
    if (durable) window.dispatchEvent(new Event('hearthfire:flush'));
    else if (valueRef.current !== initialValue) {
      flushDebounce({ [fieldKey]: valueRef.current }).catch(() => onErrorRef.current());
    }
  }, [durable, fieldKey, flushDebounce, initialValue, valueRef, onErrorRef]);
  return { value, setValue, handleChange, handleBlur };
};
