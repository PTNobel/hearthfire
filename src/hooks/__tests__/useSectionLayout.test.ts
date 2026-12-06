import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { moveKey, orderKeys, parseLayout, useSectionLayout } from '../useSectionLayout';

beforeEach(() => localStorage.clear());

describe('orderKeys', () => {
  it('uses the saved order', () => {
    expect(orderKeys(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b']);
  });

  it('keeps a section added since the order was saved, and drops one that is gone', () => {
    expect(orderKeys(['a', 'b', 'new'], ['b', 'gone', 'b', 'a'])).toEqual(['b', 'a', 'new']);
  });

  it('falls back to the default order when nothing is saved', () => {
    expect(orderKeys(['a', 'b'], undefined)).toEqual(['a', 'b']);
  });
});

describe('moveKey', () => {
  it('swaps a section with its neighbour', () => {
    expect(moveKey(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveKey(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
  });

  it('leaves the order alone at either end or for an unknown key', () => {
    const keys = ['a', 'b'];
    expect(moveKey(keys, 'a', -1)).toBe(keys);
    expect(moveKey(keys, 'b', 1)).toBe(keys);
    expect(moveKey(keys, 'x', 1)).toBe(keys);
  });
});

describe('parseLayout', () => {
  it('reads what was saved and drops anything malformed', () => {
    expect(parseLayout('{"left":["b","a"],"right":"x","other":[1,"c"]}')).toEqual({ left: ['b', 'a'], other: ['c'] });
  });

  it('gives an empty layout for nothing saved or broken JSON', () => {
    expect(parseLayout(null)).toEqual({});
    expect(parseLayout('{oops')).toEqual({});
    expect(parseLayout('[1]')).toEqual({});
  });
});

describe('useSectionLayout', () => {
  it('saves a move in the browser, so the next visit gets the same order, and reset forgets it', () => {
    const { result } = renderHook(() => useSectionLayout('layout:fox'));
    act(() => result.current.move('left', ['a', 'b'], 'b', -1));
    expect(result.current.order('left', ['a', 'b'])).toEqual(['b', 'a']);

    const next = renderHook(() => useSectionLayout('layout:fox'));
    expect(next.result.current.order('left', ['a', 'b'])).toEqual(['b', 'a']);

    act(() => result.current.reset());
    expect(result.current.order('left', ['a', 'b'])).toEqual(['a', 'b']);
    expect(localStorage.getItem('layout:fox')).toBeNull();
  });

  it('reads the order saved under a new key when the key changes', () => {
    localStorage.setItem('layout:ranger', '{"left":["b","a"]}');
    const { result, rerender } = renderHook(({ key }) => useSectionLayout(key), { initialProps: { key: 'layout:fox' } });
    expect(result.current.order('left', ['a', 'b'])).toEqual(['a', 'b']);
    rerender({ key: 'layout:ranger' });
    expect(result.current.order('left', ['a', 'b'])).toEqual(['b', 'a']);
  });

  it('keeps a move another tab of the same browser saved since this one loaded', () => {
    const { result } = renderHook(() => useSectionLayout('layout:fox'));
    localStorage.setItem('layout:fox', '{"right":["d","c"]}');
    act(() => result.current.move('left', ['a', 'b'], 'b', -1));
    expect(JSON.parse(localStorage.getItem('layout:fox')!)).toEqual({ left: ['b', 'a'], right: ['d', 'c'] });
  });

  it('keeps every move in the shown order when the browser cannot save it', () => {
    localStorage.setItem('layout:fox', '{"left":["a","b","c"]}');
    const { result } = renderHook(() => useSectionLayout('layout:fox'));
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    act(() => result.current.move('left', ['a', 'b', 'c'], 'c', -1));
    act(() => result.current.move('left', ['a', 'b', 'c'], 'c', -1));
    full.mockRestore();
    expect(result.current.order('left', ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
  });
});
