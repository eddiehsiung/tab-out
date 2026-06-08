// Chrome API actions — ported from app.js

export async function restoreGroup(groupId: string) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find((g: { id: string }) => g.id === groupId);
  if (!group || group.tabs.length === 0) return;

  const [chromeGroups, allOpenTabs] = await Promise.all([
    chrome.tabGroups.query({}),
    chrome.tabs.query({}),
  ]);
  const existing = chromeGroups.find((g: chrome.tabGroups.TabGroup) => g.title === group.name);

  const tabIds: number[] = [];
  for (const savedTab of group.tabs) {
    const openTab = allOpenTabs.find((t: chrome.tabs.Tab) => t.url === savedTab.url);
    if (openTab) {
      await chrome.tabs.update(openTab.id!, { active: true });
      await chrome.windows.update(openTab.windowId, { focused: true });
      tabIds.push(openTab.id!);
    } else {
      const newTab = await chrome.tabs.create({ url: savedTab.url, active: false });
      tabIds.push(newTab.id!);
    }
  }

  if (existing) {
    await chrome.tabs.group({ tabIds, groupId: existing.id });
  } else {
    const newGroupId = await chrome.tabs.group({ tabIds });
    await chrome.tabGroups.update(newGroupId, { title: group.name, color: group.color });
  }
}

export async function restoreSingleTab(groupId: string, tabUrl: string) {
  if (!tabUrl || tabUrl.startsWith('chrome-extension://') || tabUrl.startsWith('chrome://')) return;
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find((g: { id: string }) => g.id === groupId);
  if (!group) return;

  const [chromeGroups, allOpenTabs] = await Promise.all([
    chrome.tabGroups.query({}),
    chrome.tabs.query({}),
  ]);
  const existing = chromeGroups.find((g: chrome.tabGroups.TabGroup) =>
    g.title === group.name || g.title === group.name + ' ↗'
  );
  const openTab = allOpenTabs.find((t: chrome.tabs.Tab) => t.url === tabUrl);

  let tabId: number;
  if (openTab) {
    await chrome.tabs.update(openTab.id!, { active: true });
    await chrome.windows.update(openTab.windowId, { focused: true });
    tabId = openTab.id!;
  } else {
    const newTab = await chrome.tabs.create({ url: tabUrl, active: true });
    tabId = newTab.id!;
  }

  if (existing) {
    await chrome.tabs.group({ tabIds: [tabId], groupId: existing.id });
  } else {
    const newGroupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(newGroupId, { title: group.name + ' ↗', color: group.color });
  }
}

export async function deleteTabFromLocalGroup(groupId: string, tabUrl: string) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find((g: { id: string }) => g.id === groupId);
  if (!group) return;

  const entry = group.tabs.find((t: { url: string; tabId?: number }) => t.url === tabUrl);
  if (entry) {
    try {
      const allTabs = await chrome.tabs.query({});
      const match = allTabs.find((t: chrome.tabs.Tab) =>
        (entry.tabId && t.id === entry.tabId) || t.url === tabUrl
      );
      if (match) await chrome.tabs.remove(match.id!);
    } catch { /* tab already closed */ }
  }

  group.tabs = group.tabs.filter((t: { url: string }) => t.url !== tabUrl);
  const updated = group.tabs.length > 0
    ? localGroups
    : localGroups.filter((g: { id: string }) => g.id !== groupId);
  await chrome.storage.local.set({ localGroups: updated });
}

export async function deleteLocalGroup(groupId: string) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  await chrome.storage.local.set({
    localGroups: localGroups.filter((g: { id: string }) => g.id !== groupId),
  });
}

export async function renameLocalGroup(groupId: string, name: string) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find((g: { id: string }) => g.id === groupId);
  if (!group || group.name === name) return;
  group.name = name;
  await chrome.storage.local.set({ localGroups });
}

export async function updateLocalGroupDescription(groupId: string, description: string) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find((g: { id: string }) => g.id === groupId);
  if (!group || group.description === description) return;
  group.description = description;
  await chrome.storage.local.set({ localGroups });
}

export async function renameFolder(folderId: string, name: string) {
  const { folders = [] } = await chrome.storage.local.get('folders');
  const folder = folders.find((f: { id: string }) => f.id === folderId);
  if (!folder || folder.name === name) return;
  folder.name = name;
  await chrome.storage.local.set({ folders });
}

export async function toggleFolderCollapsed(folderId: string) {
  const { folders = [] } = await chrome.storage.local.get('folders');
  const folder = folders.find((f: { id: string }) => f.id === folderId);
  if (!folder) return;
  folder.collapsed = !folder.collapsed;
  await chrome.storage.local.set({ folders });
}
