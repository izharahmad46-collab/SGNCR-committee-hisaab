import { useEffect, useRef } from 'react';

interface CapacitorAppPlugin {
  addListener?: (
    eventName: 'backButton',
    listenerFunc: (event: { canGoBack?: boolean }) => void,
  ) => Promise<{ remove: () => Promise<void> | void }> | { remove: () => Promise<void> | void };
  exitApp?: () => Promise<void> | void;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    Plugins?: {
      App?: CapacitorAppPlugin;
    };
  };
}

const GUARD_BASE_KEY = '__amanat_back_guard_base__';
const GUARD_ACTIVE_KEY = '__amanat_back_guard_active__';

export interface MobileBackButtonOptions {
  /** Called when the user presses hardware/gesture/browser Back. */
  onBackPress: () => void;
  /** Whether the guard is currently active (true throughout app lifetime). */
  enabled?: boolean;
}

/**
 * Safely exits the application ONLY after explicit user confirmation
 * ("हां, ऐप बंद करें").
 * - In Android Capacitor WebView: calls Capacitor.Plugins.App.exitApp().
 * - In Mobile Browser / PWA: disables the trap and steps back out of the guard history entries.
 * Returns `true` if native exit was triggered, `false` if browser fallback was used.
 */
export function performConfirmedAppExit(releaseGuard: () => void): boolean {
  releaseGuard();
  const capWindow = window as CapacitorWindow;
  const appPlugin = capWindow.Capacitor?.Plugins?.App;

  if (appPlugin && typeof appPlugin.exitApp === 'function') {
    try {
      void appPlugin.exitApp();
      return true;
    } catch {
      // Fall through to browser fallback
    }
  }

  try {
    // Attempt to leave the two guard entries we pushed on mount.
    window.history.go(-2);
  } catch {
    try {
      window.history.back();
    } catch {
      // Browser sandbox blocked programmatic exit
    }
  }
  return false;
}

/**
 * Unified Back Button Controller for:
 * 1. Android WebView / Capacitor (`Capacitor.Plugins.App` `backButton` event)
 * 2. Mobile Browser (Chrome/Safari/Samsung Internet via History API `popstate`)
 * 3. Installed PWA (standalone display mode via History API `popstate`)
 *
 * Guarantees:
 * - Single Back press NEVER closes the app abruptly.
 * - Double Back press NEVER closes the app without explicit confirmation.
 * - Back press NEVER triggers logout.
 */
export function useMobileBackButton({ onBackPress, enabled = true }: MobileBackButtonOptions) {
  const onBackPressRef = useRef(onBackPress);
  const guardReleasedRef = useRef(false);

  useEffect(() => {
    onBackPressRef.current = onBackPress;
  }, [onBackPress]);

  const pushGuardEntry = () => {
    if (guardReleasedRef.current) return;
    try {
      const currentState = window.history.state;
      if (!currentState || currentState[GUARD_ACTIVE_KEY] !== true) {
        window.history.pushState(
          { ...(typeof currentState === 'object' && currentState ? currentState : {}), [GUARD_ACTIVE_KEY]: true },
          '',
          window.location.href,
        );
      }
    } catch {
      // Some restricted iframes/sandboxes restrict pushState
    }
  };

  useEffect(() => {
    if (!enabled) return;
    guardReleasedRef.current = false;

    // 1. Seed a two-layer history trap so back press fires `popstate` inside the app
    try {
      const existingState = window.history.state;
      if (!existingState || (!existingState[GUARD_BASE_KEY] && !existingState[GUARD_ACTIVE_KEY])) {
        window.history.replaceState(
          { ...(typeof existingState === 'object' && existingState ? existingState : {}), [GUARD_BASE_KEY]: true },
          '',
          window.location.href,
        );
      }
      pushGuardEntry();
    } catch {
      // Ignore in restricted environments
    }

    // 2. Listen to browser/PWA Back button (`popstate`)
    const handlePopState = () => {
      if (guardReleasedRef.current) return;
      // Immediately re-arm the trap so a 2nd Back press STILL stays inside the app
      pushGuardEntry();
      onBackPressRef.current();
    };
    window.addEventListener('popstate', handlePopState);

    // 3. Listen to Android Capacitor hardware/gesture Back button when running inside APK/WebView
    let capHandle: { remove: () => Promise<void> | void } | null = null;
    let disposed = false;

    const capWindow = window as CapacitorWindow;
    const appPlugin = capWindow.Capacitor?.Plugins?.App;
    if (appPlugin && typeof appPlugin.addListener === 'function') {
      try {
        const result = appPlugin.addListener('backButton', () => {
          if (guardReleasedRef.current) return;
          onBackPressRef.current();
        });
        if (result && typeof (result as Promise<{ remove: () => void }>).then === 'function') {
          (result as Promise<{ remove: () => Promise<void> | void }>)
            .then((handle) => {
              if (disposed) {
                try {
                  void handle?.remove?.();
                } catch {
                  // Ignore cleanup error
                }
              } else {
                capHandle = handle;
              }
            })
            .catch(() => undefined);
        } else if (result && typeof (result as { remove?: unknown }).remove === 'function') {
          capHandle = result as { remove: () => Promise<void> | void };
        }
      } catch {
        // Ignore if Capacitor bridge is unavailable
      }
    }

    return () => {
      disposed = true;
      window.removeEventListener('popstate', handlePopState);
      if (capHandle && typeof capHandle.remove === 'function') {
        try {
          void capHandle.remove();
        } catch {
          // Ignore cleanup error
        }
      }
    };
  }, [enabled]);

  return {
    releaseGuard: () => {
      guardReleasedRef.current = true;
    },
    rearmGuard: () => {
      guardReleasedRef.current = false;
      pushGuardEntry();
    },
  };
}

/**
 * Lightweight global `<form>` dirty detector so pressing Back while the user
 * has typed unsaved data into ANY form inside the app warns before discarding input.
 * Search/filter inputs outside `<form>` elements or tagged `data-ignore-dirty="true"` are ignored.
 */
export function useGlobalFormDirtyTracker(resetKey: string) {
  const dirtyRef = useRef(false);

  useEffect(() => {
    dirtyRef.current = false;
  }, [resetKey]);

  useEffect(() => {
    const isRelevantFormField = (target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => {
      if (!(target instanceof HTMLElement)) return false;
      if (target.dataset.ignoreDirty === 'true') return false;
      const form = target.closest('form');
      if (!form || form.dataset.ignoreDirty === 'true') return false;
      if (target instanceof HTMLInputElement) {
        if (['search', 'hidden', 'submit', 'button', 'reset'].includes(target.type)) return false;
        return true;
      }
      return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
    };

    const markDirty = (event: Event) => {
      if (!isRelevantFormField(event.target)) return;
      const el = event.target;
      const value = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')
        ? String(el.checked)
        : (el.value ?? '');
      if (value.trim().length > 0) {
        dirtyRef.current = true;
      }
    };

    const clearDirty = () => {
      dirtyRef.current = false;
    };

    document.addEventListener('input', markDirty, true);
    document.addEventListener('change', markDirty, true);
    document.addEventListener('submit', clearDirty, true);
    document.addEventListener('reset', clearDirty, true);

    return () => {
      document.removeEventListener('input', markDirty, true);
      document.removeEventListener('change', markDirty, true);
      document.removeEventListener('submit', clearDirty, true);
      document.removeEventListener('reset', clearDirty, true);
    };
  }, []);

  return {
    isAnyFormDirty: () => dirtyRef.current,
    clearFormDirty: () => {
      dirtyRef.current = false;
    },
  };
}
