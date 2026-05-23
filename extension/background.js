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

/**
 * updateBadge()
 *
 * Counts open real-web tabs and updates the extension's toolbar badge.
 * "Real" tabs = not chrome://, not extension pages, not about:blank.
 */
async function updateBadge() {
  try {
    const tabs = await chrome.tabs.query({});

    // Only count actual web pages — skip browser internals and extension pages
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

    // Don't show "0" — an empty badge is cleaner
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });

    if (count === 0) return;

    // Pick badge color based on workload level
    let color;
    if (count <= 10) {
      color = '#3d7a4a'; // Green — you're in control
    } else if (count <= 20) {
      color = '#b8892e'; // Amber — things are piling up
    } else {
      color = '#b35a5a'; // Red — time to focus and close some tabs
    }

    await chrome.action.setBadgeBackgroundColor({ color });

  } catch {
    // If something goes wrong, clear the badge rather than show stale data
    chrome.action.setBadgeText({ text: '' });
  }
}

// ─── Local group sync ─────────────────────────────────────────────────────────

/**
 * syncTabGroups()
 *
 * Merges currently open Chrome tab groups into localGroups in storage.
 * Matching is by group name — same name = same local group (merge tabs).
 * Local groups are never deleted here; they persist until the user prunes them.
 */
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
          !url.startsWith('chrome://') &&
          !url.startsWith('chrome-extension://') &&
          !url.startsWith('about:')
        );
      });

      if (realTabs.length === 0) continue;

      let local = localGroups.find(g => g.name === cg.title);
      if (!local) {
        local = {
          id:        Date.now().toString() + Math.random().toString(36).slice(2),
          name:      cg.title,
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

      // Merge by URL: add new tabs, update titles of existing ones
      const urlMap = new Map(local.tabs.map(t => [t.url, t]));
      for (const tab of realTabs) {
        if (urlMap.has(tab.url)) {
          urlMap.get(tab.url).title = tab.title || tab.url;
        } else {
          local.tabs.push({
            url:     tab.url,
            title:   tab.title || tab.url,
            addedAt: new Date().toISOString(),
          });
        }
      }
    }

    await chrome.storage.local.set({ localGroups });
  } catch (err) {
    console.error('[tab-out] syncTabGroups failed:', err);
  }
}

// ─── Sync mode: in-memory tab cache ──────────────────────────────────────────
// Maps tabId → { groupId, url } so we can detect closes and navigations.
// Rebuilt on each syncTabGroups() call and kept current via onUpdated.
const tabCache = new Map();

async function buildTabCache() {
  const allTabs = await chrome.tabs.query({});
  tabCache.clear();
  for (const tab of allTabs) {
    tabCache.set(tab.id, { groupId: tab.groupId ?? -1, url: tab.url });
  }
}

/**
 * removeTabFromLocalGroup(chromeGroupId, url)
 *
 * If a local group with syncMode:true maps to the given Chrome group,
 * removes the URL from that local group.
 */
async function removeTabFromLocalGroup(chromeGroupId, url) {
  if (!chromeGroupId || chromeGroupId === -1 || !url) return;
  try {
    const [{ localGroups = [] }, chromeGroups] = await Promise.all([
      chrome.storage.local.get('localGroups'),
      chrome.tabGroups.query({}),
    ]);
    const cg    = chromeGroups.find(g => g.id === chromeGroupId);
    if (!cg) return;
    const local = localGroups.find(g => g.name === cg.title);
    if (!local) return;
    local.tabs = local.tabs.filter(t => t.url !== url);
    await chrome.storage.local.set({ localGroups });
  } catch (err) {
    console.error('[tab-out] removeTabFromLocalGroup failed:', err);
  }
}

// Debounce so rapid tab changes don't hammer storage
let syncTimer = null;
function scheduleSyncTabGroups() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncTabGroups, 500);
}

// ─── Event listeners ──────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  updateBadge();
  await syncTabGroups();
  await buildTabCache();
});

chrome.runtime.onStartup.addListener(async () => {
  updateBadge();
  await syncTabGroups();
  await buildTabCache();
});

chrome.tabs.onCreated.addListener((tab) => {
  updateBadge();
  tabCache.set(tab.id, { groupId: tab.groupId ?? -1, url: tab.url });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  updateBadge();
  const cached = tabCache.get(tabId);
  tabCache.delete(tabId);
  if (cached) await removeTabFromLocalGroup(cached.groupId, cached.url);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  updateBadge();

  const cached = tabCache.get(tabId) || { groupId: -1, url: '' };

  // Tab navigated to a new URL while inside a synced group
  if ('url' in changeInfo && cached.groupId && cached.groupId !== -1) {
    await removeTabFromLocalGroup(cached.groupId, cached.url);
    // New URL will be picked up by the next syncTabGroups call
  }

  // Update cache
  if ('groupId' in changeInfo) cached.groupId = changeInfo.groupId ?? -1;
  if ('url'     in changeInfo) cached.url     = changeInfo.url;
  tabCache.set(tabId, cached);

  if ('groupId' in changeInfo) scheduleSyncTabGroups();
});

chrome.tabGroups.onCreated.addListener(() => scheduleSyncTabGroups());
chrome.tabGroups.onUpdated.addListener(() => scheduleSyncTabGroups());

// ─── Initial run ─────────────────────────────────────────────────────────────

updateBadge();
syncTabGroups().then(() => buildTabCache());
