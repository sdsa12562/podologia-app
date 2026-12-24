import { useCallback, useEffect, useRef, useState } from 'react';

interface IndicatorGeometry {
  left: number;
  width: number;
  ready: boolean;
}

/**
 * Measures the active `[role="tab"][aria-selected="true"]` button inside a tablist
 * and returns GPU-friendly left/width coordinates for a sliding underline bar.
 */
export function useSlidingTabIndicator(activeKey: string) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [indicator, setIndicator] = useState<IndicatorGeometry>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = useCallback(() => {
    const container = listRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!activeBtn) return;
    setIndicator({
      left: activeBtn.offsetLeft,
      width: activeBtn.offsetWidth,
      ready: true,
    });
  }, []);

  useEffect(() => {
    measure();
    const raf = window.requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', measure);
    };
  }, [activeKey, measure]);

  return { listRef, indicator };
}
