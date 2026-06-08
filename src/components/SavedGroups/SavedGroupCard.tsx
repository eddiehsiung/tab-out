import { useState } from 'react';
import type { LocalGroup } from '../../lib/storage';
import {
  groupColor, formatMonthYear, tabLabel, faviconUrl,
} from '../../lib/utils';
import {
  restoreSingleTab, deleteTabFromLocalGroup, restoreGroup, deleteLocalGroup,
  renameLocalGroup, updateLocalGroupDescription,
} from '../../lib/actions';

interface Props {
  group: LocalGroup;
  isOpen: boolean;
  initialCollapsed: boolean;
  onToggleCollapsed: (id: string, collapsed: boolean) => void;
  searchQuery?: string;
}

export function SavedGroupCard({ group, isOpen, initialCollapsed, onToggleCollapsed, searchQuery }: Props) {
  const [collapsed, setCollapsed]      = useState(initialCollapsed);
  const [overflowVisible, setOverflow] = useState(false);
  const color = groupColor(group.color);
  const q = searchQuery?.trim().toLowerCase() ?? '';

  // Auto-expand when search is active
  const effectivelyCollapsed = q ? false : collapsed;

  function toggleCollapse() {
    const next = !collapsed;
    setCollapsed(next);
    onToggleCollapsed(group.id, next);
  }

  // (display slices computed above, after search filtering)

  // Filter tabs when searching — by label or URL
  const visibleTabs = q
    ? group.tabs.filter(t =>
        tabLabel(t.title ?? '', t.url ?? '').toLowerCase().includes(q) ||
        (t.url ?? '').toLowerCase().includes(q)
      )
    : group.tabs;

  const displayTabs = visibleTabs.slice(0, 10);
  const hiddenTabs  = visibleTabs.slice(10);

  return (
    <div
      className={`mission-card saved-group-card${effectivelyCollapsed ? ' collapsed' : ''}`}
      data-local-group-id={group.id}
      style={{ '--group-color': color } as React.CSSProperties}
      data-name={group.name.toLowerCase()}
      data-desc={(group.description ?? '').toLowerCase()}
      data-tabs={group.tabs.map(t => (t.title ?? '').toLowerCase()).join(' ')}
    >
      <div className="mission-content">
        <div className="mission-top" onClick={toggleCollapse}>
          <div className="group-color-dot" style={{ '--group-color': color } as React.CSSProperties} />
          {isOpen
            ? <span className="group-name-input" style={{ cursor: 'default' }}>{group.name}</span>
            : <input
                className="group-name-input"
                defaultValue={group.name}
                spellCheck={false}
                onClick={e => e.stopPropagation()}
                onBlur={e => renameLocalGroup(group.id, e.target.value)}
              />
          }
          <span className="open-tabs-badge">
            {group.tabs.length} tab{group.tabs.length !== 1 ? 's' : ''}
          </span>
          {isOpen && <span className="group-open-badge">Open in Chrome</span>}
          {group.updatedAt && (
            <span className="group-last-active">{formatMonthYear(group.updatedAt)}</span>
          )}
          <svg className="group-chevron" xmlns="http://www.w3.org/2000/svg" fill="none"
            viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
          </svg>
          <div className="mission-top-break" />
          <textarea
            className="group-description"
            placeholder="Add a description…"
            rows={1}
            defaultValue={group.description ?? ''}
            onClick={e => e.stopPropagation()}
            onBlur={e => updateLocalGroupDescription(group.id, e.target.value)}
          />
        </div>

        <div className="mission-pages">
          {displayTabs.map(tab => (
            <TabChip key={tab.url} groupId={group.id} tab={tab} />
          ))}
          {hiddenTabs.length > 0 && (overflowVisible
            ? hiddenTabs.map(tab => <TabChip key={tab.url} groupId={group.id} tab={tab} />)
            : <div className="page-chip page-chip-overflow clickable" onClick={() => setOverflow(true)}>
                <span className="chip-text">+{hiddenTabs.length} more</span>
              </div>
          )}
        </div>

        <div className="actions">
          <button className="action-btn" onClick={() => restoreGroup(group.id)}>
            Resume
          </button>
          <button className="action-btn danger" onClick={() => deleteLocalGroup(group.id)}>
            Delete group
          </button>
        </div>
      </div>
    </div>
  );
}

function TabChip({ groupId, tab }: { groupId: string; tab: LocalGroup['tabs'][number] }) {
  const label   = tabLabel(tab.title ?? '', tab.url ?? '');
  const favicon = faviconUrl(tab.url ?? '');
  return (
    <div
      className="page-chip clickable"
      title="Restore this tab"
      onClick={() => restoreSingleTab(groupId, tab.url ?? '')}
    >
      {favicon && (
        <img className="chip-favicon" src={favicon} alt=""
          onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
      )}
      <span className="chip-text">{label}</span>
      <div className="chip-actions">
        <button
          className="chip-action chip-close"
          title="Remove from group"
          onClick={e => { e.stopPropagation(); deleteTabFromLocalGroup(groupId, tab.url ?? ''); }}
        >
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"
            strokeWidth="2.5" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
