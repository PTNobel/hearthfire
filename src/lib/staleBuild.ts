// sessionStorage survives the reload and scopes the cooldown to this tab.
export const recoverStaleBuild = (canReload: () => boolean, reload = () => window.location.reload()): boolean => {
  if (!navigator.onLine || !canReload()) return false;
  const key = 'hearthfire:last-build-reload';
  const now = Date.now();
  try {
    if (now - Number(sessionStorage.getItem(key)) < 10_000) return false;
    sessionStorage.setItem(key, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
};
