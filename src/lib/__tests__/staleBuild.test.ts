import { afterEach, expect, it, vi } from 'vitest';
import { recoverStaleBuild } from '../staleBuild';

afterEach(() => { sessionStorage.clear(); vi.useRealTimers(); });

it('leaves outstanding edits in place and limits reloads across a deploy', () => {
  vi.useFakeTimers();
  const reload = vi.fn();
  expect(recoverStaleBuild(() => false, reload)).toBe(false);
  expect(reload).not.toHaveBeenCalled();
  expect(recoverStaleBuild(() => true, reload)).toBe(true);
  expect(recoverStaleBuild(() => true, reload)).toBe(false);
  vi.advanceTimersByTime(10_000);
  expect(recoverStaleBuild(() => true, reload)).toBe(true);
  expect(reload).toHaveBeenCalledTimes(2);
});
