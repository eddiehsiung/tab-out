import { useMemo, useState } from 'react';
import { useOpenTabs } from './hooks/useOpenTabs';
import { useSavedGroups } from './hooks/useSavedGroups';
import { useDeferred } from './hooks/useDeferred';
import { useViewMode } from './hooks/useViewMode';
import { Header } from './components/Layout/Header';
import { Footer } from './components/Layout/Footer';
import { SearchBar } from './components/Layout/SearchBar';
import { OpenTabsSection } from './components/OpenTabs/OpenTabsSection';
import { SavedGroupsSection } from './components/SavedGroups/SavedGroupsSection';
import { DeferredColumn } from './components/Deferred/DeferredColumn';

export default function App() {
  const { openTabs, chromeTabGroups }                           = useOpenTabs();
  const { localGroups, localGroupsOrder, folders, foldersOrder } = useSavedGroups();
  const { active, archived }                                    = useDeferred();
  const { viewMode, setViewMode }                               = useViewMode();
  const [searchQuery, setSearchQuery]                           = useState('');

  const openGroupNames = useMemo(
    () => new Set(chromeTabGroups.map(g => g.title ?? '')),
    [chromeTabGroups]
  );

  const realTabCount = openTabs.filter(t => {
    const u = t.url || '';
    return u && !u.startsWith('chrome://') && !u.startsWith('chrome-extension://') && !u.startsWith('about:') && !t.isTabOut;
  }).length;

  return (
    <div className="container">
      <Header />
      <SearchBar query={searchQuery} onChange={setSearchQuery} />

      <div className="dashboard-columns" id="dashboardColumns">
        <div className="active-section" id="openTabsSection" style={{ display: 'block' }}>
          <OpenTabsSection
            openTabs={openTabs}
            chromeTabGroups={chromeTabGroups}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            searchQuery={searchQuery}
          />
          <SavedGroupsSection
            localGroups={localGroups}
            localGroupsOrder={localGroupsOrder}
            folders={folders}
            foldersOrder={foldersOrder}
            openGroupNames={openGroupNames}
            searchQuery={searchQuery}
          />
        </div>

        <DeferredColumn active={active} archived={archived} />
      </div>

      <Footer tabCount={realTabCount} />
    </div>
  );
}
