import { useCallback, useEffect, useRef, useState } from 'react';

type UseTimedRevealOptions = {
  autoHideMs?: number;
  tripleTapWindowMs?: number;
};

type TapTracker = {
  id: string | null;
  count: number;
  lastTapAt: number;
};

const DEFAULT_AUTO_HIDE_MS = 3000;
const DEFAULT_TRIPLE_TAP_WINDOW_MS = 550;

export function useTimedReveal(options: UseTimedRevealOptions = {}) {
  const {
    autoHideMs = DEFAULT_AUTO_HIDE_MS,
    tripleTapWindowMs = DEFAULT_TRIPLE_TAP_WINDOW_MS,
  } = options;
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapTrackerRef = useRef<TapTracker>({
    id: null,
    count: 0,
    lastTapAt: 0,
  });

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const resetTapTracker = useCallback(() => {
    tapTrackerRef.current = {
      id: null,
      count: 0,
      lastTapAt: 0,
    };
  }, []);

  const hide = useCallback(() => {
    clearHideTimer();
    setRevealedId(null);
  }, [clearHideTimer]);

  const scheduleAutoHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = setTimeout(() => {
      setRevealedId(null);
      hideTimerRef.current = null;
    }, autoHideMs);
  }, [autoHideMs, clearHideTimer]);

  const reveal = useCallback(
    (id: string) => {
      resetTapTracker();
      setRevealedId(id);
      scheduleAutoHide();
    },
    [resetTapTracker, scheduleAutoHide]
  );

  const registerTap = useCallback(
    (id: string) => {
      const now = Date.now();
      const previous = tapTrackerRef.current;

      if (previous.id !== id || now - previous.lastTapAt > tripleTapWindowMs) {
        tapTrackerRef.current = {
          id,
          count: 1,
          lastTapAt: now,
        };
        return false;
      }

      const nextCount = previous.count + 1;
      tapTrackerRef.current = {
        id,
        count: nextCount,
        lastTapAt: now,
      };

      if (nextCount >= 3) {
        reveal(id);
        return true;
      }

      return false;
    },
    [reveal, tripleTapWindowMs]
  );

  const registerLongPress = useCallback(
    (id: string) => {
      reveal(id);
    },
    [reveal]
  );

  useEffect(() => () => clearHideTimer(), [clearHideTimer]);

  return {
    revealedId,
    hide,
    reveal,
    registerTap,
    registerLongPress,
    restartAutoHide: scheduleAutoHide,
    isRevealed: (id: string) => revealedId === id,
  };
}
