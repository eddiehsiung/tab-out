import { useState, useRef } from 'react';
import type { TabGroupCard as TabGroupCardType } from '../../lib/groupTabs';
import type { OpenTab } from '../../hooks/useOpenTabs';
import { tabLabel, faviconUrl, CHROME_GROUP_COLORS } from '../../lib/utils';
import { focusTab, closeTabsExact, saveTabForLater, playCloseSound, shootConfetti } from '../../lib/tabActions';

interface Props {
  group: TabGroupCardType;
  searchQuery?: string;
  onClosed?: () => void; // reserved for future use
}

const VISIBLE_LIMIT = 8;

export function TabGroupCard({ group, searchQuery }: Props) {
  const [overflowVisible, setOverflow]   = useState(false);
  const [removing, setRemoving]          = useState(false);
  const [closingTabIds, setClosingTabIds] = useState<Set<number>>(new Set());
  const cardRef                          = useRef<HTMLDivElement>(null);

  const q          = searchQuery?.trim().toLowerCase() ?? '';
  const color      = CHROME_GROUP_COLORS[group.color] ?? CHROME_GROUP_COLORS.grey;
  const isUngrouped = group.id === 'ungrouped';
  const stableId   = 'tabgroup-' + String(group.id).replace(/[^a-z0-9]/gi, '-');

  const urlCounts  = group.tabs.reduce<Record<string, number>>((acc, t) => { acc[t.url] = (acc[t.url] ?? 0) + 1; return acc; }, {});
  const dupeUrls   = Object.entries(urlCounts).filter(([, c]) => c > 1);
  const totalExtras = dupeUrls.reduce((s, [, c]) => s + c - 1, 0);
  const seen = new Set<string>();
  const uniqueTabs = group.tabs.filter(t => { if (seen.has(t.url)) return false; seen.add(t.url); return true; });

  const displayTabs = q
    ? uniqueTabs.filter(t => tabLabel(t.title, t.url).toLowerCase().includes(q) || t.url.toLowerCase().includes(q))
    : uniqueTabs;

  const visibleTabs = displayTabs.slice(0, q ? displayTabs.length : VISIBLE_LIMIT);
  const hiddenTabs  = q ? [] : displayTabs.slice(VISIBLE_LIMIT);

  function closeSingleTab(chipEl: HTMLElement | null, tabId: number) {
    if (chipEl) {
      const rect = chipEl.getBoundingClientRect();
      shootConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
    }
    playCloseSound();
    setClosingTabIds(prev => new Set(prev).add(tabId));
    setTimeout(() => chrome.tabs.remove(tabId), 200);
  }

  async function closeAll() {
    if (!cardRef.current) return;
    playCloseSound();
    const rect = cardRef.current.getBoundingClientRect();
    shootConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
    setRemoving(true);
    const urls = group.tabs.map(t => t.url);
    setTimeout(async () => {
      await closeTabsExact(urls);
    }, 250);
  }

  return (
    <div
      ref={cardRef}
      className={`mission-card has-group-color${removing ? ' closing' : ''}`}
      data-group-stable-id={stableId}
      style={{ '--group-color': color } as React.CSSProperties}
    >
      <div className="status-bar" />
      <div className="mission-content">
        <div className="mission-top">
          <div className="group-color-dot" style={{ '--group-color': color } as React.CSSProperties} />
          <span className="mission-name" style={isUngrouped ? { color: 'var(--muted)', fontWeight: 400, fontStyle: 'italic' } : {}}>
            {group.name || 'Unnamed'}
          </span>
          <span className="open-tabs-badge">
            {group.tabs.length} tab{group.tabs.length !== 1 ? 's' : ''} open
          </span>
          {totalExtras > 0 && (
            <span className="open-tabs-badge" style={{color:'var(--accent-amber)',background:'rgba(200,113,58,0.08)'}}>
              {totalExtras} duplicate{totalExtras !== 1 ? 's' : ''}
            </span>
          )}
        </div>

        <div className="mission-pages">
          {visibleTabs.map(tab => (
            <TabChip key={tab.url} tab={tab} dupeCount={urlCounts[tab.url] ?? 1}
              closing={closingTabIds.has(tab.id)}
              onFocus={() => focusTab(tab.url)}
              onClose={(el) => closeSingleTab(el, tab.id)}
              onSave={() => saveTabForLater({ url: tab.url, title: tab.title })} />
          ))}
          {hiddenTabs.length > 0 && (overflowVisible
            ? hiddenTabs.map(tab => (
                <TabChip key={tab.url} tab={tab} dupeCount={urlCounts[tab.url] ?? 1}
                  closing={closingTabIds.has(tab.id)}
                  onFocus={() => focusTab(tab.url)}
                  onClose={(el) => closeSingleTab(el, tab.id)}
                  onSave={() => saveTabForLater({ url: tab.url, title: tab.title })} />
              ))
            : <div className="page-chip page-chip-overflow clickable" data-group-stable-id={stableId}
                onClick={() => setOverflow(true)}>
                <span className="chip-text">+{hiddenTabs.length} more</span>
              </div>
          )}
        </div>

        <div className="actions">
          <button className="action-btn close-tabs" onClick={closeAll}>
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor" style={{width:12,height:12,display:'inline',marginRight:4}}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
            Close {group.tabs.length} tab{group.tabs.length !== 1 ? 's' : ''}
          </button>
        </div>
      </div>
    </div>
  );
}

function TabChip({ tab, dupeCount, closing, onFocus, onClose, onSave }: {
  tab: OpenTab; dupeCount: number; closing: boolean;
  onFocus: () => void; onClose: (el: HTMLElement | null) => void; onSave: () => void;
}) {
  const label    = tabLabel(tab.title, tab.url);
  const favicon  = faviconUrl(tab.url);
  const chipRef  = useRef<HTMLDivElement>(null);
  return (
    <div ref={chipRef}
      className={`page-chip clickable${dupeCount > 1 ? ' chip-has-dupes' : ''}${closing ? ' chip-closing' : ''}`}
      data-action="focus-tab" data-tab-url={tab.url} data-tab-id={tab.id}
      title={tab.title} onClick={closing ? undefined : onFocus}>
      {favicon && <img className="chip-favicon" src={favicon} alt=""
        onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />}
      <span className="chip-text">{label}</span>
      {dupeCount > 1 && <span className="chip-dupe-badge">({dupeCount}x)</span>}
      <div className="chip-actions">
        <button className="chip-action chip-save" title="Save for later"
          onClick={e => { e.stopPropagation(); onSave(); }}>
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" />
          </svg>
        </button>
        <button className="chip-action chip-close" title="Close tab"
          onClick={e => { e.stopPropagation(); onClose(chipRef.current); }}>
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="2.5" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
