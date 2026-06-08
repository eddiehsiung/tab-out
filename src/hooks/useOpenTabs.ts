import { useState, useEffect } from 'react';

export interface OpenTab {
  id: number;
  url: string;
  title: string;
  windowId: number;
  active: boolean;
  groupId: number;
  isTabOut: boolean;
}

export function useOpenTabs() {
  const [openTabs, setOpenTabs] = useState<OpenTab[]>([]);
  const [chromeTabGroups, setChromeTabGroups] = useState<chrome.tabGroups.TabGroup[]>([]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const extensionId = chrome.runtime.id;
    const newtabUrl = `chrome-extension://${extensionId}/index.html`;

    async function fetchTabs() {
      try {
        const [tabs, groups] = await Promise.all([
          chrome.tabs.query({}),
          chrome.tabGroups.query({}),
        ]);
        setOpenTabs(tabs.map(t => ({
          id:        t.id!,
          url:       t.url || '',
          title:     t.title || '',
          windowId:  t.windowId,
          active:    t.active,
          groupId:   t.groupId ?? -1,
          isTabOut:  t.url === newtabUrl || t.url === 'chrome://newtab/',
        })));
        setChromeTabGroups(groups);
      } catch {
        setOpenTabs([]);
        setChromeTabGroups([]);
      }
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(fetchTabs, 150);
    }

    function onUpdated(_: number, changeInfo: chrome.tabs.TabChangeInfo) {
      if (changeInfo.status === 'complete') schedule();
    }

    fetchTabs();
    chrome.tabs.onCreated.addListener(schedule);
    chrome.tabs.onRemoved.addListener(schedule);
    chrome.tabs.onUpdated.addListener(onUpdated);

    return () => {
      clearTimeout(timer);
      chrome.tabs.onCreated.removeListener(schedule);
      chrome.tabs.onRemoved.removeListener(schedule);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);

  return { openTabs, chromeTabGroups };
}
