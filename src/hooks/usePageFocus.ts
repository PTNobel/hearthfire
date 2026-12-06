import { createContext, useContext, useLayoutEffect, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';

export const LastPageContext = createContext<RefObject<string> | null>(null);

// Run when the new layout actually mounts, including after lazy loading or a game read.
export const usePageFocus = () => {
  const lastPageRef = useContext(LastPageContext);
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    if (lastPageRef && lastPageRef.current !== pathname) {
      lastPageRef.current = pathname;
      document.getElementById('main-content')?.focus();
    }
  }, [lastPageRef, pathname]);
};
