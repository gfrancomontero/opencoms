// The few things only the Mac app can do. In a plain browser (development) they fall back gracefully.

declare global {
  interface Window {
    __opencomsNative?: boolean;
    webkit?: { messageHandlers?: { opencoms?: { postMessage: (m: unknown) => void } } };
  }
}

const bridge = () => window.webkit?.messageHandlers?.opencoms;

export const isNative = () => !!window.__opencomsNative && !!bridge();

/** The macOS folder picker. Resolves to the chosen path, or null if cancelled. */
export function pickFolder(): Promise<string | null> {
  if (!isNative()) {
    const p = window.prompt('Folder to sort (full path):');
    return Promise.resolve(p?.trim() || null);
  }
  return new Promise((resolve) => {
    const onPicked = (e: Event) => {
      window.removeEventListener('opencoms:picked', onPicked);
      const d = (e as CustomEvent<{ path?: string }>).detail;
      resolve(d?.path ?? null);
    };
    window.addEventListener('opencoms:picked', onPicked);
    bridge()!.postMessage({ action: 'pickFolder' });
  });
}

export function openPrivacySettings() {
  if (isNative()) bridge()!.postMessage({ action: 'openPrivacy' });
  else void fetch('/api/open-privacy-settings', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
}

/** A system notification, only shown when the app isn't in front. */
export function notify(title: string, body: string) {
  if (isNative()) bridge()!.postMessage({ action: 'notify', title, body });
}

/** Select the item in a Finder window. */
export function revealInFinder(item: { path: string }) {
  if (isNative()) bridge()!.postMessage({ action: 'reveal', path: item.path });
  else void fetch('/api/reveal', { method: 'POST', body: JSON.stringify({ path: item.path }), headers: { 'Content-Type': 'application/json' } });
}
