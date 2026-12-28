import { useEffect, useRef, useState } from 'react';
import {
  EMPTY_LIVE_PRESENCE,
  pingLivePresence,
} from '../services/presenceService';
import { LivePresenceSummary } from '../types';

const HEARTBEAT_INTERVAL_MS = 15_000;

export function useLivePresence(
  enabled: boolean,
  isWorking: boolean
): LivePresenceSummary {
  const [presence, setPresence] = useState<LivePresenceSummary>(EMPTY_LIVE_PRESENCE);
  const workingRef = useRef<boolean>(isWorking);
  const inFlightRef = useRef<boolean>(false);

  workingRef.current = isWorking;

  useEffect(() => {
    if (!enabled) {
      setPresence(EMPTY_LIVE_PRESENCE);
      return;
    }

    let cancelled = false;

    const sendPing = async (force = false) => {
      if (cancelled) return;
      const docWithPip =
        typeof document !== 'undefined'
          ? (document as Document & { pictureInPictureElement?: Element | null })
          : null;
      const winWithDocPip =
        typeof window !== 'undefined'
          ? (window as Window & { documentPictureInPicture?: { window?: Window | null } })
          : null;
      const isWorkingInPip =
        (Boolean(docWithPip?.pictureInPictureElement) ||
          Boolean(winWithDocPip?.documentPictureInPicture?.window)) &&
        workingRef.current;
      if (!force && docWithPip && docWithPip.visibilityState === 'hidden' && !isWorkingInPip) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      if (inFlightRef.current && !force) return;

      inFlightRef.current = true;
      try {
        const next = await pingLivePresence(workingRef.current);
        if (!cancelled) {
          setPresence(next);
        }
      } catch {
        // Keep last known presence summary during transient network hiccups
      } finally {
        inFlightRef.current = false;
      }
    };

    void sendPing(true);

    const interval = window.setInterval(() => {
      void sendPing(false);
    }, HEARTBEAT_INTERVAL_MS);

    const onVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void sendPing(true);
      }
    };

    const onOnline = () => {
      void sendPing(true);
    };

    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    window.addEventListener('online', onOnline);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.removeEventListener('online', onOnline);
    };
  }, [enabled, isWorking]);

  return presence;
}
