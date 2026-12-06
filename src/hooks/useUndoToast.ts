import { useCallback, useEffect, useRef } from 'react';
import { useToastOptional } from '@/components/app/Toast/ToastContext';

// An Undo belongs to the editor that issued it, including its character and save baseline.
export const useUndoToast = () => {
  const toast = useToastOptional();
  const scope = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, []);
  return useCallback((message: string, run: () => void) => {
    if (scope.current) toast?.addToast(message, 'info', { run, signal: scope.current.signal });
  }, [toast]);
};
