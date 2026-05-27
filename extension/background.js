/**
 * background.js — Service Worker for Badge Updates
 *
 * Chrome's "always-on" background script for Tab Out.
 * Its only job: keep the toolbar badge showing the current open tab count.
 *
 * Since we no longer have a server, we query chrome.tabs directly.
 * The badge counts real web tabs (skipping chrome:// and extension pages).
 *
 * Color coding gives a quick at-a-glance health signal:
 *   Green  (#3d7a4a) → 1–10 tabs  (focused, manageable)
 *   Amber  (#b8892e) → 11–20 tabs (getting busy)
 *   Red    (#b35a5a) → 21+ tabs   (time to cull!)
 */

// ─── Badge updater ────────────────────────────────────────────────────────────

async function updateBadge() {
  try {
    const tabs = await chrome.tabs.query({});

    const count = tabs.filter(t => {
      const url = t.url || '';
      return (
        !url.startsWith('chrome://') &&
        !url.startsWith('chrome-extension://') &&
        !url.startsWith('about:') &&
        !url.startsWith('edge://') &&
        !url.startsWith('brave://')
      );
    }).length;

    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });

    if (count === 0) return;

    let color;
    if (count <= 10) {
      color = '#3d7a4a';
    } else if (count <= 20) {
      color = '#b8892e';
    } else {
      color = '#b35a5a';
    }

    await chrome.action.setBadgeBackgroundColor({ color });

  } catch {
    chrome.action.setBadgeText({ text: '' });
  }
}

// ─── Local group sync ─────────────────────────────────────────────────────────

/**
 * syncTabGroups()
 *
 * Reconciles currently open Chrome tab groups with localGroups in storage.
 * Matching priority per tab: tabId first → URL fallback → add new entry.
 *
 * After merging, prunes entries that have a tabId not present in the active
 * Chrome group — those tabs were closed while the group was still open.
 * Entries without tabId (saved from a previous session or dissolved group)
 * are never pruned.
 */
// Matches a Chrome group title back to a local group, accounting for the
// partial-resume suffix (e.g. "Research ↗" maps to local group "Research").
function findLocalGroup(localGroups, chromeTitle) {
  return localGroups.find(g => g.name === chromeTitle || chromeTitle === g.name + ' ↗');
}

async function syncTabGroups() {
  try {
    const chromeGroups = await chrome.tabGroups.query({});
    const { localGroups = [] } = await chrome.storage.local.get('localGroups');

    for (const cg of chromeGroups) {
      if (!cg.title) continue;

      const groupTabs = await chrome.tabs.query({ groupId: cg.id });
      const realTabs = groupTabs.filter(t => {
        const url = t.url || '';
        return (
          url &&
          !url.startsWith('chrome://') &&
          !url.startsWith('chrome-extension://') &&
          !url.startsWith('about:')
        );
      });

      if (realTabs.length === 0) continue;

      let local = findLocalGroup(localGroups, cg.title);
      if (!local) {
        local = {
          id:        Date.now().toString() + Math.random().toString(36).slice(2),
          name:      cg.title.replace(/ ↗$/, ''),
          color:     cg.color,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          tabs:      [],
        };
        localGroups.push(local);
      } else {
        local.color     = cg.color;
        local.updatedAt = new Date().toISOString();
      }

      const tabIdMap = new Map(local.tabs.filter(t => t.tabId).map(t => [t.tabId, t]));
      const urlMap   = new Map(local.tabs.map(t => [t.url, t]));

      for (const tab of realTabs) {
        const byTabId = tab.id ? tabIdMap.get(tab.id) : null;
        if (byTabId) {
          // Known live tab — update URL and title in place
          if (byTabId.url !== tab.url) {
            urlMap.delete(byTabId.url);
            byTabId.url = tab.url;
            urlMap.set(tab.url, byTabId);
          }
          byTabId.title = tab.title || tab.url;
        } else {
          const byUrl = urlMap.get(tab.url);
          if (byUrl) {
            // Existing saved entry — associate the live tabId
            byUrl.tabId = tab.id;
            byUrl.title = tab.title || tab.url;
          } else {
            // Genuinely new tab
            const entry = {
              tabId:   tab.id,
              url:     tab.url,
              title:   tab.title || tab.url,
              addedAt: new Date().toISOString(),
            };
            local.tabs.push(entry);
            if (tab.id) tabIdMap.set(tab.id, entry);
            urlMap.set(tab.url, entry);
          }
        }
      }

      // Prune entries whose tab was individually closed (tabId not in active Chrome group).
      // tabGroups.onRemoved clears tabIds before this runs for group dissolution,
      // so snapshot entries (no tabId) are never pruned.
      const activeTabIds = new Set(realTabs.filter(t => t.id).map(t => t.id));
      local.tabs = local.tabs.filter(t => !t.tabId || activeTabIds.has(t.tabId));

    }

    await chrome.storage.local.set({ localGroups });
  } catch (err) {
    console.error('[tab-out] syncTabGroups failed:', err);
  }
}

// ─── In-memory tab cache ──────────────────────────────────────────────────────
// Maps tabId → { groupId, url, localGroupId }
// localGroupId is the stable local group ID resolved when the tab joins a Chrome group.
// Rebuilt on service worker startup via buildTabCache().
const tabCache = new Map();

async function buildTabCache() {
  const [allTabs, chromeGroups, { localGroups = [] }] = await Promise.all([
    chrome.tabs.query({}),
    chrome.tabGroups.query({}),
    chrome.storage.local.get('localGroups'),
  ]);
  const chromeToLocalId = new Map(
    chromeGroups.map(cg => {
      const local = findLocalGroup(localGroups, cg.title);
      return [cg.id, local?.id ?? null];
    })
  );
  tabCache.clear();
  for (const tab of allTabs) {
    const groupId      = tab.groupId ?? -1;
    const localGroupId = groupId !== -1 ? (chromeToLocalId.get(groupId) ?? null) : null;
    tabCache.set(tab.id, { groupId, url: tab.url, localGroupId });
  }
}

// Debounce so rapid tab changes don't hammer storage
let syncTimer = null;
function scheduleSyncTabGroups() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncTabGroups, 500);
}

// ─── Event listeners ──────────────────────────────────────────────────────────

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

// Clears all persisted tabIds from localGroups.
// Tab IDs are session-scoped — on reload or restart they're invalid and would
// cause the prune step in syncTabGroups to incorrectly remove saved entries.
async function clearPersistedTabIds() {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  let changed = false;
  for (const g of localGroups) {
    for (const t of g.tabs) {
      if (t.tabId !== undefined) { delete t.tabId; changed = true; }
    }
  }
  if (changed) await chrome.storage.local.set({ localGroups });
}

chrome.runtime.onInstalled.addListener(async () => {
  await clearPersistedTabIds();
  updateBadge();
  await buildTabCache();
  await syncTabGroups();
});

// On browser restart, Chrome assigns new tab IDs — clear persisted tabIds so
// syncTabGroups falls back to URL matching on the first sync of the new session.
chrome.runtime.onStartup.addListener(async () => {
  await clearPersistedTabIds();
  updateBadge();
  await buildTabCache();
  await syncTabGroups();
});

chrome.tabs.onCreated.addListener((tab) => {
  updateBadge();
  tabCache.set(tab.id, { groupId: tab.groupId ?? -1, url: tab.url, localGroupId: null });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  updateBadge();
  const cached = tabCache.get(tabId);
  tabCache.delete(tabId);
  // Only sync if we know this tab was in a Chrome group — prevents spurious prune
  // runs when tabCache is empty (SW just woke up) and we can't tell if the closed
  // tab was grouped or not. Ungrouped tab closes should never touch saved groups.
  if (cached && cached.groupId !== -1) {
    scheduleSyncTabGroups();
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  updateBadge();

  const cached = tabCache.get(tabId) || { groupId: tab.groupId ?? -1, url: tab.url || '', localGroupId: null };

  // Tab joined or left a Chrome group — resolve and cache the local group ID
  if ('groupId' in changeInfo) {
    const newGroupId = changeInfo.groupId ?? -1;
    cached.groupId = newGroupId;
    if (newGroupId !== -1) {
      try {
        const [chromeGroups, { localGroups = [] }] = await Promise.all([
          chrome.tabGroups.query({}),
          chrome.storage.local.get('localGroups'),
        ]);
        const cg = chromeGroups.find(g => g.id === newGroupId);
        cached.localGroupId = (cg && findLocalGroup(localGroups, cg.title)?.id) ?? null;
      } catch { cached.localGroupId = null; }
    } else {
      cached.localGroupId = null;
    }
    scheduleSyncTabGroups();
  }

  // Sync after page load for any tab in a Chrome group — ensures the real URL is
  // captured even if sync fired earlier when the tab still showed chrome://newtab/.
  if (changeInfo.status === 'complete' && cached.groupId !== -1) {
    scheduleSyncTabGroups();
  }

  // Tab navigated — update URL by tabId (not URL), avoiding duplicate entries
  if (cached.localGroupId) {
    if ('url' in changeInfo && changeInfo.url !== cached.url) {
      try {
        const { localGroups = [] } = await chrome.storage.local.get('localGroups');
        const local = localGroups.find(g => g.id === cached.localGroupId);
        const entry = local?.tabs.find(t => t.tabId === tabId);
        if (entry) {
          entry.url = changeInfo.url;
          await chrome.storage.local.set({ localGroups });
        }
      } catch (err) { console.error('[tab-out] url update failed:', err); }
    }

    const newTitle = changeInfo.title || (changeInfo.status === 'complete' ? tab.title : null);
    if (newTitle) {
      try {
        const { localGroups = [] } = await chrome.storage.local.get('localGroups');
        const local = localGroups.find(g => g.id === cached.localGroupId);
        const entry = local?.tabs.find(t => t.tabId === tabId);
        if (entry && entry.title !== newTitle) {
          entry.title = newTitle;
          await chrome.storage.local.set({ localGroups });
        }
      } catch (err) { console.error('[tab-out] title update failed:', err); }
    }
  }

  if ('url' in changeInfo) cached.url = changeInfo.url;
  tabCache.set(tabId, cached);
});

chrome.tabGroups.onCreated.addListener(() => scheduleSyncTabGroups());
chrome.tabGroups.onUpdated.addListener(() => scheduleSyncTabGroups());

// When a Chrome group dissolves, clear tabIds from its local group entries.
// This turns them from "live tab" entries into plain saved URLs that syncTabGroups
// will never prune — preserving the group as a restorable snapshot.
chrome.tabGroups.onRemoved.addListener(async (group) => {
  if (!group.title) return;
  try {
    const { localGroups = [] } = await chrome.storage.local.get('localGroups');
    const local = findLocalGroup(localGroups, group.title);
    if (!local) return;
    let changed = false;
    for (const t of local.tabs) {
      if (t.tabId !== undefined) { delete t.tabId; changed = true; }
    }
    if (changed) await chrome.storage.local.set({ localGroups });
  } catch (err) { console.error('[tab-out] tabGroups.onRemoved failed:', err); }
});

// ─── Initial run ─────────────────────────────────────────────────────────────

updateBadge();
buildTabCache().then(() => syncTabGroups());
