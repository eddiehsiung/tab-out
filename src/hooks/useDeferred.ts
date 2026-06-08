import { useState, useEffect } from 'react';
import { type DeferredItem, getStorage } from '../lib/storage';

export interface DeferredState {
  active:   DeferredItem[];
  archived: DeferredItem[];
}

export function useDeferred() {
  const [state, setState] = useState<DeferredState>({ active: [], archived: [] });

  useEffect(() => {
    async function fetchDeferred() {
      const { deferred = [] } = await getStorage('deferred');
      const visible = deferred.filter(t => !t.dismissed);
      setState({
        active:   visible.filter(t => !t.completed),
        archived: visible.filter(t => t.completed),
      });
    }

    fetchDeferred();

    function onStorageChanged(
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) {
      if (area === 'local' && 'deferred' in changes) fetchDeferred();
    }

    chrome.storage.onChanged.addListener(onStorageChanged);
    return () => chrome.storage.onChanged.removeListener(onStorageChanged);
  }, []);

  return state;
}
