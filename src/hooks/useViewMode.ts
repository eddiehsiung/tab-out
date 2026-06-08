import { useState, useEffect } from 'react';
import { getStorage, setStorage } from '../lib/storage';

export type ViewMode = 'domains' | 'groups';

export function useViewMode() {
  const [viewMode, setViewModeState] = useState<ViewMode>('domains');

  useEffect(() => {
    getStorage('tabOutViewMode').then(({ tabOutViewMode }) => {
      if (tabOutViewMode) setViewModeState(tabOutViewMode);
    });
  }, []);

  function setViewMode(mode: ViewMode) {
    setViewModeState(mode);
    setStorage({ tabOutViewMode: mode });
  }

  return { viewMode, setViewMode };
}
