import { useState, useEffect } from 'react';
import { type LocalGroup, type Folder, getStorage } from '../lib/storage';

export interface SavedGroupsState {
  localGroups: LocalGroup[];
  localGroupsOrder: string[];
  folders: Folder[];
  foldersOrder: string[];
}

export function useSavedGroups() {
  const [state, setState] = useState<SavedGroupsState>({
    localGroups:      [],
    localGroupsOrder: [],
    folders:          [],
    foldersOrder:     [],
  });

  useEffect(() => {
    async function fetchSavedGroups() {
      const data = await getStorage(['localGroups', 'localGroupsOrder', 'folders', 'foldersOrder']);
      setState({
        localGroups:      data.localGroups      ?? [],
        localGroupsOrder: data.localGroupsOrder ?? [],
        folders:          data.folders          ?? [],
        foldersOrder:     data.foldersOrder     ?? [],
      });
    }

    fetchSavedGroups();

    function onStorageChanged(
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) {
      if (area !== 'local') return;

      // foldersOrder/localGroupsOrder reorders are intentionally excluded —
      // drag-drop updates order in DOM first, then persists, to avoid re-render flicker.
      if ('folders' in changes) { fetchSavedGroups(); return; }

      if ('localGroups' in changes) {
        const prev: LocalGroup[] = changes.localGroups.oldValue ?? [];
        const next: LocalGroup[] = changes.localGroups.newValue ?? [];
        if (prev.length !== next.length) { fetchSavedGroups(); return; }
        const structureChanged = next.some(g => {
          const p = prev.find(p => p.id === g.id);
          return !p
            || (p.tabs?.length ?? 0) !== (g.tabs?.length ?? 0)
            || p.folderId !== g.folderId;
        });
        if (structureChanged) fetchSavedGroups();
      }
    }

    chrome.storage.onChanged.addListener(onStorageChanged);
    return () => chrome.storage.onChanged.removeListener(onStorageChanged);
  }, []);

  return state;
}
