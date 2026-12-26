import { useCallback, useEffect, useRef, useState } from 'react';

const KEEP_SCREEN_ON_STORAGE_KEY = 'infinity_rewards_keep_screen_on_v1';

export function readKeepScreenOnPref(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(KEEP_SCREEN_ON_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeKeepScreenOnPref(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEEP_SCREEN_ON_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota errors safely
  }
}

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

export function useScreenWakeLock(enabled: boolean) {
  const [isWakeLockActive, setIsWakeLockActive] = useState(false);
  const [isSupported] = useState<boolean>(() => {
    if (typeof navigator === 'undefined') return false;
    return Boolean((navigator as unknown as NavigatorWithWakeLock).wakeLock?.request);
  });

  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const releaseWakeLock = useCallback(async () => {
    const current = sentinelRef.current;
    sentinelRef.current = null;
    setIsWakeLockActive(false);
    if (current && !current.released) {
      try {
        await current.release();
      } catch {
        // Ignore release errors when browser already reclaimed lock
      }
    }
  }, []);

  const requestWakeLock = useCallback(async () => {
    if (!enabledRef.current || typeof document === 'undefined') return;
    if (document.visibilityState !== 'visible') return;
    if (sentinelRef.current && !sentinelRef.current.released) return;

    const nav = navigator as unknown as NavigatorWithWakeLock;
    if (!nav.wakeLock?.request) return;

    try {
      const sentinel = await nav.wakeLock.request('screen');
      if (!enabledRef.current) {
        await sentinel.release().catch(() => {});
        return;
      }
      sentinelRef.current = sentinel;
      setIsWakeLockActive(true);
      const handleRelease = () => {
        if (sentinelRef.current === sentinel) {
          sentinelRef.current = null;
        }
        setIsWakeLockActive(false);
      };
      sentinel.addEventListener?.('release', handleRelease);
    } catch {
      // Mobile browsers sometimes deny Wake Lock until a user tap/scroll or on low battery
      setIsWakeLockActive(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      void releaseWakeLock();
      return;
    }

    void requestWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && enabledRef.current) {
        void requestWakeLock();
      } else if (document.visibilityState !== 'visible') {
        setIsWakeLockActive(false);
      }
    };

    const handleGesture = () => {
      if (enabledRef.current && (!sentinelRef.current || sentinelRef.current.released)) {
        void requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });

    // Safety periodic check while visible in case browser dropped lock silently
    const timer = window.setInterval(() => {
      if (
        enabledRef.current &&
        document.visibilityState === 'visible' &&
        (!sentinelRef.current || sentinelRef.current.released)
      ) {
        void requestWakeLock();
      }
    }, 25_000);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
      void releaseWakeLock();
    };
  }, [enabled, requestWakeLock, releaseWakeLock]);

  return { isSupported, isWakeLockActive };
}
