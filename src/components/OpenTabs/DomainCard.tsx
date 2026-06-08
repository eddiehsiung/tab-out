import { useState, useRef } from 'react';
import type { DomainGroup } from '../../lib/groupTabs';
import { friendlyDomain, tabLabel, faviconUrl } from '../../lib/utils';
import { focusTab, closeTabsByUrls, closeTabsExact, saveTabForLater, playCloseSound, shootConfetti } from '../../lib/tabActions';

interface Props {
  group: DomainGroup;
  searchQuery?: string;
  onClosed?: () => void; // reserved for future use
}

const VISIBLE_LIMIT = 8;

export function DomainCard({ group, searchQuery }: Props) {
  const [overflowVisible, setOverflow] = useState(false);
  const [removing, setRemoving]        = useState(false);
  const [closingTabIds, setClosingTabIds] = useState<Set<number>>(new Set());
  const cardRef                          = useRef<HTMLDivElement>(null);
  const q = searchQuery?.trim().toLowerCase() ?? '';

  const isLanding = group.domain === '__landing-pages__';
  const name      = isLanding ? 'Homepages' : (group.label ?? friendlyDomain(group.domain));
  const stableId  = 'domain-' + group.domain.replace(/[^a-z0-9]/g, '-');

  // Deduplicate for display
  const seen = new Set<string>();
  const uniqueTabs = group.tabs.filter(t => { if (seen.has(t.url)) return false; seen.add(t.url); return true; });
  const urlCounts  = group.tabs.reduce<Record<string, number>>((acc, t) => { acc[t.url] = (acc[t.url] ?? 0) + 1; return acc; }, {});
  const dupeUrls   = Object.entries(urlCounts).filter(([, c]) => c > 1);
  const totalExtras = dupeUrls.reduce((s, [, c]) => s + c - 1, 0);

  // Filter chips when searching
  const displayTabs = q
    ? uniqueTabs.filter(t => tabLabel(t.title, t.url).toLowerCase().includes(q) || t.url.toLowerCase().includes(q))
    : uniqueTabs;

  const visibleTabs = displayTabs.slice(0, q ? displayTabs.length : VISIBLE_LIMIT);
  const hiddenTabs  = q ? [] : displayTabs.slice(VISIBLE_LIMIT);

  function closeAll() {
    if (!cardRef.current) return;
    playCloseSound();
    const rect = cardRef.current.getBoundingClientRect();
    shootConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
    setRemoving(true);
    const urls = group.tabs.map(t => t.url);
    // Delay actual tab closure so CSS animation (250ms) plays first
    setTimeout(async () => {
      if (isLanding) await closeTabsExact(urls);
      else await closeTabsByUrls(urls);
    }, 250);
  }

  async function closeDupes() {
    const urlsToClose: string[] = [];
    for (const [url, count] of dupeUrls) {
      for (let i = 1; i < count; i++) urlsToClose.push(url);
    }
    const allTabs = await chrome.tabs.query({});
    const seen = new Map<string, boolean>();
    const toClose: number[] = [];
    for (const tab of allTabs) {
      if (!urlsToClose.includes(tab.url ?? '')) continue;
      if (seen.get(tab.url ?? '')) { toClose.push(tab.id!); }
      else seen.set(tab.url ?? '', true);
    }
    if (toClose.length) await chrome.tabs.remove(toClose);
  }

  function closeSingleTab(chipEl: HTMLElement | null, tabId: number) {
    if (chipEl) {
      const rect = chipEl.getBoundingClientRect();
      shootConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
    }
    playCloseSound();
    setClosingTabIds(prev => new Set(prev).add(tabId));
    setTimeout(() => chrome.tabs.remove(tabId), 200);
  }

  return (
    <div
      ref={cardRef}
      className={`mission-card domain-card ${totalExtras > 0 ? 'has-amber-bar' : 'has-neutral-bar'}${removing ? ' closing' : ''}`}
      data-domain-id={stableId}
    >
      <div className="status-bar" />
      <div className="mission-content">
        <div className="mission-top">
          <span className="mission-name">{name}</span>
          <span className="open-tabs-badge">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor" style={{width:13,height:13,display:'inline',marginRight:3}}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418" />
            </svg>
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
            <TabChip
              key={tab.url}
              tab={tab}
              dupeCount={urlCounts[tab.url] ?? 1}
              closing={closingTabIds.has(tab.id)}
              onFocus={() => focusTab(tab.url)}
              onClose={el => closeSingleTab(el, tab.id)}
              onSave={() => saveTabForLater({ url: tab.url, title: tab.title })}
            />
          ))}
          {hiddenTabs.length > 0 && (overflowVisible
            ? hiddenTabs.map(tab => (
                <TabChip key={tab.url} tab={tab} dupeCount={urlCounts[tab.url] ?? 1}
                  closing={closingTabIds.has(tab.id)}
                  onFocus={() => focusTab(tab.url)}
                  onClose={el => closeSingleTab(el, tab.id)}
                  onSave={() => saveTabForLater({ url: tab.url, title: tab.title })} />
              ))
            : <div className="page-chip page-chip-overflow clickable" data-domain-id={stableId}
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
          {totalExtras > 0 && (
            <button className="action-btn" onClick={closeDupes}>
              Close {totalExtras} duplicate{totalExtras !== 1 ? 's' : ''}
            </button>
          )}
        </div>
      </div>
      <div className="mission-meta">
        <div className="mission-page-count">{group.tabs.length}</div>
        <div className="mission-page-label">tabs</div>
      </div>
    </div>
  );
}

function TabChip({ tab, dupeCount, closing, onFocus, onClose, onSave }: {
  tab: OpenTab;
  dupeCount: number;
  closing: boolean;
  onFocus: () => void;
  onClose: (el: HTMLElement | null) => void;
  onSave: () => void;
}) {
  const label   = tabLabel(tab.title, tab.url);
  const favicon = faviconUrl(tab.url);
  const chipRef = useRef<HTMLDivElement>(null);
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

// needed for import
import type { OpenTab } from '../../hooks/useOpenTabs';
