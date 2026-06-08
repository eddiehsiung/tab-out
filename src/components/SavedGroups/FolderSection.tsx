import { useState } from 'react';
import type { Folder, LocalGroup } from '../../lib/storage';
import { renameFolder, toggleFolderCollapsed } from '../../lib/actions';
import { IS_PANEL } from '../../lib/utils';
import { SavedGroupCard } from './SavedGroupCard';

interface Props {
  folder: Folder;
  groups: LocalGroup[];
  openGroupNames: Set<string>;
  expandedIds: Set<string>;
  onToggleCollapsed: (id: string, collapsed: boolean) => void;
  searchQuery?: string;
}

export function FolderSection({ folder, groups, openGroupNames, expandedIds, onToggleCollapsed, searchQuery }: Props) {
  const [collapsed, setCollapsed] = useState(!!folder.collapsed);
  const effectivelyCollapsed = searchQuery?.trim() ? false : collapsed;

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    toggleFolderCollapsed(folder.id);
  }

  return (
    <div
      className={`folder-section${effectivelyCollapsed ? ' collapsed' : ''}`}
      data-folder-id={folder.id}
    >
      <div className="folder-header" data-action="toggle-folder" onClick={toggle}>
        <input
          className="folder-name-input"
          defaultValue={folder.name}
          spellCheck={false}
          onClick={e => e.stopPropagation()}
          onBlur={e => renameFolder(folder.id, e.target.value)}
        />
        <span className="folder-count">
          {groups.length} group{groups.length !== 1 ? 's' : ''}
        </span>
        <svg className="folder-chevron" xmlns="http://www.w3.org/2000/svg" fill="none"
          viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
        </svg>
      </div>
      <div
        className={`folder-groups${effectivelyCollapsed ? ' collapsed' : ''}`}
        data-folder-id={folder.id}
      >
        {groups.map(g => (
          <SavedGroupCard
            key={g.id}
            group={g}
            isOpen={openGroupNames.has(g.name)}
            initialCollapsed={IS_PANEL && !expandedIds.has(g.id)}
            onToggleCollapsed={onToggleCollapsed}
            searchQuery={searchQuery}
          />
        ))}
      </div>
    </div>
  );
}
