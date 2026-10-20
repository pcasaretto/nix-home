// SPDX-License-Identifier: GPL-3.0-or-later
// Small stateful adapter that makes asynchronous HID teardown observable to UI state.
export function createSessionRetirer({ getSession, clearSession, invalidate, setBusy, refresh }) {
  let pending = null;
  return function retire() {
    if (pending) return pending;
    const previous = getSession();
    clearSession();
    invalidate();
    setBusy(true);
    refresh();
    pending = (async () => {
      try {
        await previous?.disconnect?.();
      } finally {
        pending = null;
        setBusy(false);
        refresh();
      }
    })();
    return pending;
  };
}
