import { useState, useEffect } from 'react';
import type { LocalGroup, Folder } from '../../lib/storage';
import { IS_PANEL } from '../../lib/utils';
import { SavedGroupCard } from './SavedGroupCard';
import { FolderSection } from './FolderSection';

interface Props {
  localGroups:      LocalGroup[];
  localGroupsOrder: string[];
  folders:          Folder[];
  foldersOrder:     string[];
  openGroupNames:   Set<string>;
  searchQuery?:     string;  // from global search bar (panel mode); overrides local search
}

export function SavedGroupsSection({
  localGroups, localGroupsOrder, folders, foldersOrder, openGroupNames, searchQuery,
}: Props) {
  const search = searchQuery ?? '';
  const [expandedIds, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!IS_PANEL) return;
    chrome.storage.local.get('expandedGroupIds').then(({ expandedGroupIds = [] }) => {
      setExpanded(new Set(expandedGroupIds as string[]));
    });
  }, []);

  function handleToggleCollapsed(id: string, collapsed: boolean) {
    if (!IS_PANEL) return;
    setExpanded(prev => {
      const next = new Set(prev);
      if (collapsed) next.delete(id);
      else next.add(id);
      chrome.storage.local.set({ expandedGroupIds: [...next] });
      return next;
    });
  }

  // Sort groups by explicit order, fall back to updatedAt
  const ordered: LocalGroup[] = localGroupsOrder.length > 0
    ? (localGroupsOrder
        .map(id => localGroups.find(g => g.id === id))
        .filter(Boolean) as LocalGroup[])
    : [...localGroups].sort((a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );

  // Filter by search query
  const q = search.trim().toLowerCase();
  const filtered = q
    ? ordered.filter(g =>
        g.name.toLowerCase().includes(q) ||
        (g.description ?? '').toLowerCase().includes(q) ||
        g.tabs.some(t => (t.title ?? '').toLowerCase().includes(q))
      )
    : ordered;

  // Sort folders by explicit order
  const sortedFolders: Folder[] = foldersOrder.length > 0
    ? (foldersOrder
        .map(id => folders.find(f => f.id === id))
        .filter(Boolean) as Folder[])
    : folders;

  // Partition groups into ungrouped and per-folder
  const folderIdSet = new Set(folders.map(f => f.id));
  const ungrouped   = filtered.filter(g => !g.folderId || !folderIdSet.has(g.folderId));
  const byFolder    = new Map(folders.map(f => [f.id, [] as LocalGroup[]]));
  filtered
    .filter(g => g.folderId && byFolder.has(g.folderId))
    .forEach(g => byFolder.get(g.folderId!)!.push(g));

  const totalGroups  = localGroups.length;
  const totalFolders = folders.length;
  const countText = [
    totalFolders ? `${totalFolders} folder${totalFolders !== 1 ? 's' : ''}` : '',
    `${totalGroups} group${totalGroups !== 1 ? 's' : ''}`,
  ].filter(Boolean).join(' · ');

  if (localGroups.length === 0) return null;

  return (
    <div id="savedGroupsSection">
      <div className="section-header" style={{ marginTop: 32 }}>
        <h2>Saved groups</h2>
        <div className="section-line" />
        <div className="saved-groups-meta">
          <div className="section-count" id="savedGroupsSectionCount">{countText}</div>
          <button className="action-btn" onClick={createFolder}>+ New folder</button>
        </div>
      </div>


      <div className="missions" id="savedGroupsMissions">
        {ungrouped.map(g => (
          <SavedGroupCard
            key={g.id}
            group={g}
            isOpen={openGroupNames.has(g.name)}
            initialCollapsed={IS_PANEL && !expandedIds.has(g.id)}
            onToggleCollapsed={handleToggleCollapsed}
            searchQuery={search}
          />
        ))}
        {sortedFolders.map(f => (
          <FolderSection
            key={f.id}
            folder={f}
            groups={byFolder.get(f.id) ?? []}
            openGroupNames={openGroupNames}
            expandedIds={expandedIds}
            onToggleCollapsed={handleToggleCollapsed}
            searchQuery={search}
          />
        ))}
      </div>

      {q && filtered.length === 0 && (
        <div className="groups-no-results">No groups match your search.</div>
      )}
    </div>
  );
}

async function createFolder() {
  const name = window.prompt('Folder name:');
  if (!name?.trim()) return;
  const { folders = [] } = await chrome.storage.local.get('folders');
  folders.push({
    id:        Date.now().toString() + Math.random().toString(36).slice(2),
    name:      name.trim(),
    collapsed: false,
  });
  await chrome.storage.local.set({ folders });
}
