import { useMemo } from 'react';
import type { OpenTab } from '../../hooks/useOpenTabs';
import { groupByDomain, groupByTabGroup } from '../../lib/groupTabs';
import { closeTabsByUrls, playCloseSound } from '../../lib/tabActions';
import { tabLabel, friendlyDomain } from '../../lib/utils';
import type { ViewMode } from '../../hooks/useViewMode';
import { DomainCard } from './DomainCard';
import { TabGroupCard } from './TabGroupCard';

interface Props {
  openTabs:         OpenTab[];
  chromeTabGroups:  chrome.tabGroups.TabGroup[];
  viewMode:         ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  searchQuery?:     string;
}

export function OpenTabsSection({ openTabs, chromeTabGroups, viewMode, onViewModeChange, searchQuery }: Props) {
  const q = searchQuery?.trim().toLowerCase() ?? '';

  const realTabs = useMemo(() =>
    openTabs.filter(t => {
      const u = t.url || '';
      return u && !u.startsWith('chrome://') && !u.startsWith('chrome-extension://') && !u.startsWith('about:') && !t.isTabOut;
    }), [openTabs]);

  const domainGroups  = useMemo(() => groupByDomain(realTabs), [realTabs]);
  const tabGroupCards = useMemo(() => groupByTabGroup(realTabs, chromeTabGroups), [realTabs, chromeTabGroups]);

  // Filter groups by query when searching
  const filteredDomains = useMemo(() => {
    if (!q) return domainGroups;
    return domainGroups.filter(g => {
      const name = (g.label ?? friendlyDomain(g.domain)).toLowerCase();
      return name.includes(q) || g.tabs.some(t =>
        tabLabel(t.title, t.url).toLowerCase().includes(q) || t.url.toLowerCase().includes(q)
      );
    });
  }, [domainGroups, q]);

  const filteredGroups = useMemo(() => {
    if (!q) return tabGroupCards;
    return tabGroupCards.filter(g => {
      return g.name.toLowerCase().includes(q) || g.tabs.some(t =>
        tabLabel(t.title, t.url).toLowerCase().includes(q) || t.url.toLowerCase().includes(q)
      );
    });
  }, [tabGroupCards, q]);

  const countLabel = viewMode === 'groups'
    ? `${filteredGroups.length} group${filteredGroups.length !== 1 ? 's' : ''}`
    : `${filteredDomains.length} domain${filteredDomains.length !== 1 ? 's' : ''}`;

  async function closeAll() {
    playCloseSound();
    await closeTabsByUrls(realTabs.map(t => t.url));
  }

  if (realTabs.length === 0) return null;

  return (
    <>
      <div className="section-header">
        <h2 id="openTabsSectionTitle">Open tabs</h2>
        <div className="view-toggle">
          <button className={`toggle-opt${viewMode === 'domains' ? ' active' : ''}`}
            onClick={() => onViewModeChange('domains')}>Domains</button>
          <button className={`toggle-opt${viewMode === 'groups' ? ' active' : ''}`}
            onClick={() => onViewModeChange('groups')}>Groups</button>
        </div>
        <div className="section-line" />
        <div className="section-count" id="openTabsSectionCount">
          {countLabel}
          &nbsp;·&nbsp;
          <button className="action-btn close-tabs" style={{fontSize:11,padding:'3px 10px'}} onClick={closeAll}>
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor" style={{width:12,height:12,display:'inline',marginRight:4}}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
            Close all {realTabs.length} tabs
          </button>
        </div>
      </div>

      <div className="missions" id="openTabsMissions">
        {viewMode === 'domains'
          ? filteredDomains.map(g => <DomainCard key={g.domain} group={g} searchQuery={q} />)
          : filteredGroups.map(g => <TabGroupCard key={String(g.id)} group={g} searchQuery={q} />)
        }
      </div>
    </>
  );
}
