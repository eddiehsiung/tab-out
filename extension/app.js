/* ================================================================
   Tab Out — Side Panel / New Tab Dashboard

   Runs as the extension's side panel (and new tab page). Has direct
   access to chrome.tabs, chrome.tabGroups, and chrome.storage — no
   postMessage bridge needed.

   RENDER PATHS
   Two independent schedulers prevent unrelated events from causing
   full re-renders:

     scheduleOpenTabsRender()    — fired by chrome.tabs events
                                   re-renders open tabs section only
     scheduleSavedGroupsRender() — fired by chrome.storage.onChanged
                                   re-renders saved groups section only

   Full renderDashboard() is used only on explicit user actions
   (restore group, move to group, etc.).

   STORAGE SCHEMA  (chrome.storage.local)
     localGroups      — saved tab groups (see tab entry lifecycle below)
     localGroupsOrder — drag-to-reorder ordering of group IDs
     folders          — folder objects { id, name, collapsed }
     foldersOrder     — drag-to-reorder ordering of folder IDs
     savedTabs        — "save for later" checklist items

   TAB ENTRY LIFECYCLE  (entries inside localGroups[].tabs)
     Live entry    (tabId present) — tab is currently open in Chrome;
                                     pruned if tab closes while group is open
     Snapshot entry (no tabId)    — persists indefinitely; used to restore
                                     the group later

     tabGroups.onRemoved  → background.js clears tabId from all entries
                            → live entries become snapshots (group preserved)
     onStartup/onInstalled → background.js clears all tabId fields
                            → forces URL-based re-association on first sync
   ================================================================ */

'use strict';


/* ----------------------------------------------------------------
   CHROME TABS — Direct API Access

   Since this page IS the extension's new tab page, it has full
   access to chrome.tabs and chrome.storage. No middleman needed.
   ---------------------------------------------------------------- */

// Detect side panel context
const IS_PANEL = new URLSearchParams(location.search).has('panel');
if (IS_PANEL) document.body.classList.add('is-panel');

// All open tabs — populated by fetchOpenTabs()
let openTabs = [];
let chromeTabGroups = [];
let viewMode = 'domains'; // 'domains' | 'groups'
const expandedGroupIds   = new Set(); // panel: group cards the user has manually expanded
const collapsedGroupIds  = new Set(); // full-page: group cards the user has manually collapsed
const collapsedFolderIds = new Set(); // full-page: folders the user has manually collapsed
const expandedOverflowIds = new Set(); // cards where the user has clicked "+N more" to see all chips
let savedFolderCount = 0; // kept in sync by renderSavedGroupsSection; used by applyGroupSearch

/**
 * fetchOpenTabs()
 *
 * Reads all currently open browser tabs directly from Chrome.
 * Sets the extensionId flag so we can identify Tab Out's own pages.
 */
async function fetchOpenTabs() {
  try {
    const extensionId = chrome.runtime.id;
    // The new URL for this page is now index.html (not newtab.html)
    const newtabUrl = `chrome-extension://${extensionId}/index.html`;

    const [tabs, groups] = await Promise.all([
      chrome.tabs.query({}),
      chrome.tabGroups ? chrome.tabGroups.query({}) : Promise.resolve([]),
    ]);
    openTabs = tabs.map(t => ({
      id:       t.id,
      url:      t.url,
      title:    t.title,
      windowId: t.windowId,
      active:   t.active,
      groupId:  t.groupId,
      isTabOut: t.url === newtabUrl || t.url === 'chrome://newtab/',
    }));
    chromeTabGroups = groups;
  } catch {
    openTabs = [];
    chromeTabGroups = [];
  }
}

/**
 * closeTabsByUrls(urls)
 *
 * Closes all open tabs whose hostname matches any of the given URLs.
 * After closing, re-fetches the tab list to keep our state accurate.
 *
 * Special case: file:// URLs are matched exactly (they have no hostname).
 */
async function closeTabsByUrls(urls) {
  if (!urls || urls.length === 0) return;

  // Separate file:// URLs (exact match) from regular URLs (hostname match)
  const targetHostnames = [];
  const exactUrls = new Set();

  for (const u of urls) {
    if (u.startsWith('file://')) {
      exactUrls.add(u);
    } else {
      try { targetHostnames.push(new URL(u).hostname); }
      catch { /* skip unparseable */ }
    }
  }

  const allTabs = await chrome.tabs.query({});
  const toClose = allTabs
    .filter(tab => {
      const tabUrl = tab.url || '';
      if (tabUrl.startsWith('file://') && exactUrls.has(tabUrl)) return true;
      try {
        const tabHostname = new URL(tabUrl).hostname;
        return tabHostname && targetHostnames.includes(tabHostname);
      } catch { return false; }
    })
    .map(tab => tab.id);

  if (toClose.length > 0) await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
}

/**
 * closeTabsExact(urls)
 *
 * Closes tabs by exact URL match (not hostname). Used for landing pages
 * so closing "Gmail inbox" doesn't also close individual email threads.
 */
async function closeTabsExact(urls) {
  if (!urls || urls.length === 0) return;
  const urlSet = new Set(urls);
  const allTabs = await chrome.tabs.query({});
  const toClose = allTabs.filter(t => urlSet.has(t.url)).map(t => t.id);
  if (toClose.length > 0) await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
}

/**
 * focusTab(url)
 *
 * Switches Chrome to the tab with the given URL (exact match first,
 * then hostname fallback). Also brings the window to the front.
 */
async function focusTab(url) {
  if (!url) return;
  const allTabs = await chrome.tabs.query({});
  const currentWindow = await chrome.windows.getCurrent();

  // Try exact URL match first
  let matches = allTabs.filter(t => t.url === url);

  // Fall back to hostname match
  if (matches.length === 0) {
    try {
      const targetHost = new URL(url).hostname;
      matches = allTabs.filter(t => {
        try { return new URL(t.url).hostname === targetHost; }
        catch { return false; }
      });
    } catch {}
  }

  if (matches.length === 0) return;

  // Prefer a match in a different window so it actually switches windows
  const match = matches.find(t => t.windowId !== currentWindow.id) || matches[0];
  await chrome.tabs.update(match.id, { active: true });
  await chrome.windows.update(match.windowId, { focused: true });
}

/**
 * closeDuplicateTabs(urls, keepOne)
 *
 * Closes duplicate tabs for the given list of URLs.
 * keepOne=true → keep one copy of each, close the rest.
 * keepOne=false → close all copies.
 */
async function closeDuplicateTabs(urls, keepOne = true) {
  const allTabs = await chrome.tabs.query({});
  const toClose = [];

  for (const url of urls) {
    const matching = allTabs.filter(t => t.url === url);
    if (keepOne) {
      const keep = matching.find(t => t.active) || matching[0];
      for (const tab of matching) {
        if (tab.id !== keep.id) toClose.push(tab.id);
      }
    } else {
      for (const tab of matching) toClose.push(tab.id);
    }
  }

  if (toClose.length > 0) await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
}

/**
 * closeTabOutDupes()
 *
 * Closes all duplicate Tab Out new-tab pages except the current one.
 */
async function closeTabOutDupes() {
  const extensionId = chrome.runtime.id;
  const newtabUrl = `chrome-extension://${extensionId}/index.html`;

  const allTabs = await chrome.tabs.query({});
  const currentWindow = await chrome.windows.getCurrent();
  const tabOutTabs = allTabs.filter(t =>
    t.url === newtabUrl || t.url === 'chrome://newtab/'
  );

  if (tabOutTabs.length <= 1) return;

  // Keep the active Tab Out tab in the CURRENT window — that's the one the
  // user is looking at right now. Falls back to any active one, then the first.
  const keep =
    tabOutTabs.find(t => t.active && t.windowId === currentWindow.id) ||
    tabOutTabs.find(t => t.active) ||
    tabOutTabs[0];
  const toClose = tabOutTabs.filter(t => t.id !== keep.id).map(t => t.id);
  if (toClose.length > 0) await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
}


/* ----------------------------------------------------------------
   LOCAL GROUPS — restore and manage
   ---------------------------------------------------------------- */

async function restoreGroup(groupId) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find(g => g.id === groupId);
  if (!group || group.tabs.length === 0) return;

  const [chromeGroups, allOpenTabs] = await Promise.all([
    chrome.tabGroups.query({}),
    chrome.tabs.query({}),
  ]);
  const existing = chromeGroups.find(g => g.title === group.name);

  const tabIds = [];
  for (const savedTab of group.tabs) {
    const openTab = allOpenTabs.find(t => t.url === savedTab.url);
    if (openTab) {
      await chrome.tabs.update(openTab.id, { active: true });
      await chrome.windows.update(openTab.windowId, { focused: true });
      tabIds.push(openTab.id);
    } else {
      const newTab = await chrome.tabs.create({ url: savedTab.url, active: false });
      tabIds.push(newTab.id);
    }
  }

  if (existing) {
    await chrome.tabs.group({ tabIds, groupId: existing.id });
  } else {
    const newGroupId = await chrome.tabs.group({ tabIds });
    await chrome.tabGroups.update(newGroupId, { title: group.name, color: group.color });
  }

}

async function restoreSingleTab(groupId, tabUrl) {
  if (!tabUrl || tabUrl.startsWith('chrome-extension://') || tabUrl.startsWith('chrome://')) return;
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find(g => g.id === groupId);
  if (!group) return;

  const [chromeGroups, allOpenTabs] = await Promise.all([
    chrome.tabGroups.query({}),
    chrome.tabs.query({}),
  ]);
  const existing = chromeGroups.find(g => g.title === group.name || g.title === group.name + ' ↗');
  const openTab  = allOpenTabs.find(t => t.url === tabUrl);

  let tabId;
  if (openTab) {
    await chrome.tabs.update(openTab.id, { active: true });
    await chrome.windows.update(openTab.windowId, { focused: true });
    tabId = openTab.id;
  } else {
    const newTab = await chrome.tabs.create({ url: tabUrl, active: true });
    tabId = newTab.id;
  }

  if (existing) {
    await chrome.tabs.group({ tabIds: [tabId], groupId: existing.id });
  } else {
    const newGroupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(newGroupId, { title: group.name + ' ↗', color: group.color });
  }
}

async function deleteTabFromLocalGroup(groupId, tabUrl) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find(g => g.id === groupId);
  if (!group) return;

  // Close the Chrome tab if it's currently open
  const entry = group.tabs.find(t => t.url === tabUrl);
  if (entry) {
    try {
      const allTabs = await chrome.tabs.query({});
      const match = allTabs.find(t => (entry.tabId && t.id === entry.tabId) || t.url === tabUrl);
      if (match) await chrome.tabs.remove(match.id);
    } catch { /* tab already closed */ }
  }

  group.tabs = group.tabs.filter(t => t.url !== tabUrl);
  const updated = group.tabs.length > 0
    ? localGroups
    : localGroups.filter(g => g.id !== groupId);
  await chrome.storage.local.set({ localGroups: updated });
}

async function deleteLocalGroup(groupId) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  await chrome.storage.local.set({ localGroups: localGroups.filter(g => g.id !== groupId) });
}

async function updateLocalGroupDescription(groupId, description) {
  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find(g => g.id === groupId);
  if (!group) return;
  group.description = description;
  await chrome.storage.local.set({ localGroups });
}

function formatMonthYear(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const now  = new Date();

  const startOfToday     = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfYesterday = new Date(startOfToday - 864e5);
  const startOfWeek      = new Date(startOfToday - (now.getDay() * 864e5));
  const startOfMonth     = new Date(now.getFullYear(), now.getMonth(), 1);

  if (date >= startOfToday)     return 'Today';
  if (date >= startOfYesterday) return 'Yesterday';
  if (date >= startOfWeek)      return 'This week';
  if (date >= startOfMonth)     return 'This month';
  return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

/* ----------------------------------------------------------------
   SAVED FOR LATER — chrome.storage.local

   Replaces the old server-side SQLite + REST API with Chrome's
   built-in key-value storage. Data persists across browser sessions
   and doesn't require a running server.

   Data shape stored under the "deferred" key:
   [
     {
       id: "1712345678901",          // timestamp-based unique ID
       url: "https://example.com",
       title: "Example Page",
       savedAt: "2026-04-04T10:00:00.000Z",  // ISO date string
       completed: false,             // true = checked off (archived)
       dismissed: false              // true = dismissed without reading
     },
     ...
   ]
   ---------------------------------------------------------------- */

/**
 * saveTabForLater(tab)
 *
 * Saves a single tab to the "Saved for Later" list in chrome.storage.local.
 * @param {{ url: string, title: string }} tab
 */
async function saveTabForLater(tab) {
  const { deferred = [] } = await chrome.storage.local.get('deferred');
  deferred.push({
    id:        Date.now().toString(),
    url:       tab.url,
    title:     tab.title,
    savedAt:   new Date().toISOString(),
    completed: false,
    dismissed: false,
  });
  await chrome.storage.local.set({ deferred });
}

/**
 * getSavedTabs()
 *
 * Returns all saved tabs from chrome.storage.local.
 * Filters out dismissed items (those are gone for good).
 * Splits into active (not completed) and archived (completed).
 */
async function getSavedTabs() {
  const { deferred = [] } = await chrome.storage.local.get('deferred');
  const visible = deferred.filter(t => !t.dismissed);
  return {
    active:   visible.filter(t => !t.completed),
    archived: visible.filter(t => t.completed),
  };
}

/**
 * checkOffSavedTab(id)
 *
 * Marks a saved tab as completed (checked off). It moves to the archive.
 */
async function checkOffSavedTab(id) {
  const { deferred = [] } = await chrome.storage.local.get('deferred');
  const tab = deferred.find(t => t.id === id);
  if (tab) {
    tab.completed = true;
    tab.completedAt = new Date().toISOString();
    await chrome.storage.local.set({ deferred });
  }
}

/**
 * dismissSavedTab(id)
 *
 * Marks a saved tab as dismissed (removed from all lists).
 */
async function dismissSavedTab(id) {
  const { deferred = [] } = await chrome.storage.local.get('deferred');
  const tab = deferred.find(t => t.id === id);
  if (tab) {
    tab.dismissed = true;
    await chrome.storage.local.set({ deferred });
  }
}


/* ----------------------------------------------------------------
   UI HELPERS
   ---------------------------------------------------------------- */

/**
 * playCloseSound()
 *
 * Plays a clean "swoosh" sound when tabs are closed.
 * Built entirely with the Web Audio API — no sound files needed.
 * A filtered noise sweep that descends in pitch, like air moving.
 */
function playCloseSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const t = ctx.currentTime;

    // Swoosh: shaped white noise through a sweeping bandpass filter
    const duration = 0.25;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // Generate noise with a natural envelope (quick attack, smooth decay)
    for (let i = 0; i < data.length; i++) {
      const pos = i / data.length;
      // Envelope: ramps up fast in first 10%, then fades out smoothly
      const env = pos < 0.1 ? pos / 0.1 : Math.pow(1 - (pos - 0.1) / 0.9, 1.5);
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    // Bandpass filter sweeps from high to low — creates the "swoosh" character
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.0;
    filter.frequency.setValueAtTime(4000, t);
    filter.frequency.exponentialRampToValueAtTime(400, t + duration);

    // Volume
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

    source.connect(filter).connect(gain).connect(ctx.destination);
    source.start(t);

    setTimeout(() => ctx.close(), 500);
  } catch {
    // Audio not supported — fail silently
  }
}

/**
 * shootConfetti(x, y)
 *
 * Shoots a burst of colorful confetti particles from the given screen
 * coordinates (typically the center of a card being closed).
 * Pure CSS + JS, no libraries.
 */
function shootConfetti(x, y) {
  const colors = [
    '#c8713a', // amber
    '#e8a070', // amber light
    '#5a7a62', // sage
    '#8aaa92', // sage light
    '#5a6b7a', // slate
    '#8a9baa', // slate light
    '#d4b896', // warm paper
    '#b35a5a', // rose
  ];

  const particleCount = 17;

  for (let i = 0; i < particleCount; i++) {
    const el = document.createElement('div');

    const isCircle = Math.random() > 0.5;
    const size = 5 + Math.random() * 6; // 5–11px
    const color = colors[Math.floor(Math.random() * colors.length)];

    el.style.cssText = `
      position: fixed;
      left: ${x}px;
      top: ${y}px;
      width: ${size}px;
      height: ${size}px;
      background: ${color};
      border-radius: ${isCircle ? '50%' : '2px'};
      pointer-events: none;
      z-index: 9999;
      transform: translate(-50%, -50%);
      opacity: 1;
    `;
    document.body.appendChild(el);

    // Physics: random angle and speed for the outward burst
    const angle   = Math.random() * Math.PI * 2;
    const speed   = 60 + Math.random() * 120;
    const vx      = Math.cos(angle) * speed;
    const vy      = Math.sin(angle) * speed - 80; // bias upward
    const gravity = 200;

    const startTime = performance.now();
    const duration  = 700 + Math.random() * 200; // 700–900ms

    function frame(now) {
      const elapsed  = (now - startTime) / 1000;
      const progress = elapsed / (duration / 1000);

      if (progress >= 1) { el.remove(); return; }

      const px = vx * elapsed;
      const py = vy * elapsed + 0.5 * gravity * elapsed * elapsed;
      const opacity = progress < 0.5 ? 1 : 1 - (progress - 0.5) * 2;
      const rotate  = elapsed * 200 * (isCircle ? 0 : 1);

      el.style.transform = `translate(calc(-50% + ${px}px), calc(-50% + ${py}px)) rotate(${rotate}deg)`;
      el.style.opacity = opacity;

      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);
  }
}

/**
 * animateCardOut(card)
 *
 * Smoothly removes a mission card: fade + scale down, then confetti.
 * After the animation, checks if the grid is now empty.
 */
function animateCardOut(card) {
  if (!card) return;

  const rect = card.getBoundingClientRect();
  shootConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);

  card.classList.add('closing');
  setTimeout(() => {
    card.remove();
    checkAndShowEmptyState();
  }, 300);
}

/**
 * showToast(message)
 *
 * Brief pop-up notification at the bottom of the screen.
 */
function showToast(message) {
  const toast = document.getElementById('toast');
  document.getElementById('toastText').textContent = message;
  toast.classList.add('visible');
  setTimeout(() => toast.classList.remove('visible'), 2500);
}

/**
 * checkAndShowEmptyState()
 *
 * Shows a cheerful "Inbox zero" message when all domain cards are gone.
 */
function checkAndShowEmptyState() {
  const missionsEl = document.getElementById('openTabsMissions');
  if (!missionsEl) return;

  const remaining = missionsEl.querySelectorAll('.mission-card:not(.closing)').length;
  if (remaining > 0) return;

  missionsEl.innerHTML = `
    <div class="missions-empty-state">
      <div class="empty-checkmark">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" />
        </svg>
      </div>
      <div class="empty-title">Inbox zero, but for tabs.</div>
      <div class="empty-subtitle">You're free.</div>
    </div>
  `;

  const countEl = document.getElementById('openTabsSectionCount');
  if (countEl) countEl.textContent = '0 domains';
}

/**
 * timeAgo(dateStr)
 *
 * Converts an ISO date string into a human-friendly relative time.
 * "2026-04-04T10:00:00Z" → "2 hrs ago" or "yesterday"
 */
function timeAgo(dateStr) {
  if (!dateStr) return '';
  const then = new Date(dateStr);
  const now  = new Date();
  const diffMins  = Math.floor((now - then) / 60000);
  const diffHours = Math.floor((now - then) / 3600000);
  const diffDays  = Math.floor((now - then) / 86400000);

  if (diffMins < 1)   return 'just now';
  if (diffMins < 60)  return diffMins + ' min ago';
  if (diffHours < 24) return diffHours + ' hr' + (diffHours !== 1 ? 's' : '') + ' ago';
  if (diffDays === 1) return 'yesterday';
  return diffDays + ' days ago';
}

/**
 * getGreeting() — "Good morning / afternoon / evening"
 */
function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * getDateDisplay() — "Friday, April 4, 2026"
 */
function getDateDisplay() {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year:    'numeric',
    month:   'long',
    day:     'numeric',
  });
}


/* ----------------------------------------------------------------
   DOMAIN & TITLE CLEANUP HELPERS
   ---------------------------------------------------------------- */

// Map of known hostnames → friendly display names.
const FRIENDLY_DOMAINS = {
  'github.com':           'GitHub',
  'www.github.com':       'GitHub',
  'gist.github.com':      'GitHub Gist',
  'youtube.com':          'YouTube',
  'www.youtube.com':      'YouTube',
  'music.youtube.com':    'YouTube Music',
  'x.com':                'X',
  'www.x.com':            'X',
  'twitter.com':          'X',
  'www.twitter.com':      'X',
  'reddit.com':           'Reddit',
  'www.reddit.com':       'Reddit',
  'old.reddit.com':       'Reddit',
  'substack.com':         'Substack',
  'www.substack.com':     'Substack',
  'medium.com':           'Medium',
  'www.medium.com':       'Medium',
  'linkedin.com':         'LinkedIn',
  'www.linkedin.com':     'LinkedIn',
  'stackoverflow.com':    'Stack Overflow',
  'www.stackoverflow.com':'Stack Overflow',
  'news.ycombinator.com': 'Hacker News',
  'google.com':           'Google',
  'www.google.com':       'Google',
  'mail.google.com':      'Gmail',
  'docs.google.com':      'Google Docs',
  'drive.google.com':     'Google Drive',
  'calendar.google.com':  'Google Calendar',
  'meet.google.com':      'Google Meet',
  'gemini.google.com':    'Gemini',
  'chatgpt.com':          'ChatGPT',
  'www.chatgpt.com':      'ChatGPT',
  'chat.openai.com':      'ChatGPT',
  'claude.ai':            'Claude',
  'www.claude.ai':        'Claude',
  'code.claude.com':      'Claude Code',
  'notion.so':            'Notion',
  'www.notion.so':        'Notion',
  'figma.com':            'Figma',
  'www.figma.com':        'Figma',
  'slack.com':            'Slack',
  'app.slack.com':        'Slack',
  'discord.com':          'Discord',
  'www.discord.com':      'Discord',
  'wikipedia.org':        'Wikipedia',
  'en.wikipedia.org':     'Wikipedia',
  'amazon.com':           'Amazon',
  'www.amazon.com':       'Amazon',
  'netflix.com':          'Netflix',
  'www.netflix.com':      'Netflix',
  'spotify.com':          'Spotify',
  'open.spotify.com':     'Spotify',
  'vercel.com':           'Vercel',
  'www.vercel.com':       'Vercel',
  'npmjs.com':            'npm',
  'www.npmjs.com':        'npm',
  'developer.mozilla.org':'MDN',
  'arxiv.org':            'arXiv',
  'www.arxiv.org':        'arXiv',
  'huggingface.co':       'Hugging Face',
  'www.huggingface.co':   'Hugging Face',
  'producthunt.com':      'Product Hunt',
  'www.producthunt.com':  'Product Hunt',
  'xiaohongshu.com':      'RedNote',
  'www.xiaohongshu.com':  'RedNote',
  'local-files':          'Local Files',
};

function friendlyDomain(hostname) {
  if (!hostname) return '';
  if (FRIENDLY_DOMAINS[hostname]) return FRIENDLY_DOMAINS[hostname];

  if (hostname.endsWith('.substack.com') && hostname !== 'substack.com') {
    return capitalize(hostname.replace('.substack.com', '')) + "'s Substack";
  }
  if (hostname.endsWith('.github.io')) {
    return capitalize(hostname.replace('.github.io', '')) + ' (GitHub Pages)';
  }

  let clean = hostname
    .replace(/^www\./, '')
    .replace(/\.(com|org|net|io|co|ai|dev|app|so|me|xyz|info|us|uk|co\.uk|co\.jp)$/, '');

  return clean.split('.').map(part => capitalize(part)).join(' ');
}

function capitalize(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function stripTitleNoise(title) {
  if (!title) return '';
  // Strip leading notification count: "(2) Title"
  title = title.replace(/^\(\d+\+?\)\s*/, '');
  // Strip inline counts like "Inbox (16,359)"
  title = title.replace(/\s*\([\d,]+\+?\)\s*/g, ' ');
  // Strip email addresses (privacy + cleaner display)
  title = title.replace(/\s*[\-\u2010-\u2015]\s*[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '');
  title = title.replace(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '');
  // Clean X/Twitter format
  title = title.replace(/\s+on X:\s*/, ': ');
  title = title.replace(/\s*\/\s*X\s*$/, '');
  return title.trim();
}

function cleanTitle(title, hostname) {
  if (!title || !hostname) return title || '';

  const friendly = friendlyDomain(hostname);
  const domain   = hostname.replace(/^www\./, '');
  const seps     = [' - ', ' | ', ' — ', ' · ', ' – '];

  for (const sep of seps) {
    const idx = title.lastIndexOf(sep);
    if (idx === -1) continue;
    const suffix     = title.slice(idx + sep.length).trim();
    const suffixLow  = suffix.toLowerCase();
    if (
      suffixLow === domain.toLowerCase() ||
      suffixLow === friendly.toLowerCase() ||
      suffixLow === domain.replace(/\.\w+$/, '').toLowerCase() ||
      domain.toLowerCase().includes(suffixLow) ||
      friendly.toLowerCase().includes(suffixLow)
    ) {
      const cleaned = title.slice(0, idx).trim();
      if (cleaned.length >= 5) return cleaned;
    }
  }
  return title;
}

function smartTitle(title, url) {
  if (!url) return title || '';
  let pathname = '', hostname = '';
  try { const u = new URL(url); pathname = u.pathname; hostname = u.hostname; }
  catch { return title || ''; }

  const titleIsUrl = !title || title === url || title.startsWith(hostname) || title.startsWith('http');

  if ((hostname === 'x.com' || hostname === 'twitter.com' || hostname === 'www.x.com') && pathname.includes('/status/')) {
    const username = pathname.split('/')[1];
    if (username) return titleIsUrl ? `Post by @${username}` : title;
  }

  if (hostname === 'github.com' || hostname === 'www.github.com') {
    const parts = pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const [owner, repo, ...rest] = parts;
      if (rest[0] === 'issues' && rest[1]) return `${owner}/${repo} Issue #${rest[1]}`;
      if (rest[0] === 'pull'   && rest[1]) return `${owner}/${repo} PR #${rest[1]}`;
      if (rest[0] === 'blob' || rest[0] === 'tree') return `${owner}/${repo} — ${rest.slice(2).join('/')}`;
      if (titleIsUrl) return `${owner}/${repo}`;
    }
  }

  if ((hostname === 'www.youtube.com' || hostname === 'youtube.com') && pathname === '/watch') {
    if (titleIsUrl) return 'YouTube Video';
  }

  if ((hostname === 'www.reddit.com' || hostname === 'reddit.com' || hostname === 'old.reddit.com') && pathname.includes('/comments/')) {
    const parts  = pathname.split('/').filter(Boolean);
    const subIdx = parts.indexOf('r');
    if (subIdx !== -1 && parts[subIdx + 1]) {
      if (titleIsUrl) return `r/${parts[subIdx + 1]} post`;
    }
  }

  return title || url;
}


/* ----------------------------------------------------------------
   SVG ICON STRINGS
   ---------------------------------------------------------------- */
const ICONS = {
  tabs:    `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3 8.25V18a2.25 2.25 0 0 0 2.25 2.25h13.5A2.25 2.25 0 0 0 21 18V8.25m-18 0V6a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 6v2.25m-18 0h18" /></svg>`,
  close:   `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>`,
  archive: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m6 4.125l2.25 2.25m0 0l2.25 2.25M12 13.875l2.25-2.25M12 13.875l-2.25 2.25M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z" /></svg>`,
  focus:   `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="m4.5 19.5 15-15m0 0H8.25m11.25 0v11.25" /></svg>`,
};


/* ----------------------------------------------------------------
   IN-MEMORY STORE FOR OPEN-TAB GROUPS
   ---------------------------------------------------------------- */
let domainGroups = [];
let tabGroupCards = [];

// After any re-render, re-expand cards the user had previously expanded via "+N more"
function restoreExpandedOverflow(container) {
  if (!expandedOverflowIds.size) return;
  container.querySelectorAll('.mission-card, .saved-group-card').forEach(card => {
    const id = card.dataset.domainId || card.dataset.groupStableId || card.dataset.localGroupId;
    if (!id || !expandedOverflowIds.has(id)) return;
    const overflowContainer = card.querySelector('.page-chips-overflow');
    const overflowBtn       = card.querySelector('[data-action="expand-chips"]');
    if (overflowContainer) overflowContainer.style.display = 'contents';
    if (overflowBtn) overflowBtn.remove();
  });
}

const CHROME_GROUP_COLORS = {
  grey:   '#9e9e9e',
  blue:   '#1a73e8',
  red:    '#d93025',
  yellow: '#f9ab00',
  green:  '#1e8e3e',
  pink:   '#d01884',
  purple: '#8430ce',
  cyan:   '#007b83',
};


/* ----------------------------------------------------------------
   HELPER: filter out browser-internal pages
   ---------------------------------------------------------------- */

/**
 * getRealTabs()
 *
 * Returns tabs that are real web pages — no chrome://, extension
 * pages, about:blank, etc.
 */
function getRealTabs() {
  return openTabs.filter(t => {
    const url = t.url || '';
    return (
      !url.startsWith('chrome://') &&
      !url.startsWith('chrome-extension://') &&
      !url.startsWith('about:') &&
      !url.startsWith('edge://') &&
      !url.startsWith('brave://')
    );
  });
}

/**
 * checkTabOutDupes()
 *
 * Counts how many Tab Out pages are open. If more than 1,
 * shows a banner offering to close the extras.
 */
function checkTabOutDupes() {
  const tabOutTabs = openTabs.filter(t => t.isTabOut);
  const banner  = document.getElementById('tabOutDupeBanner');
  const countEl = document.getElementById('tabOutDupeCount');
  if (!banner) return;

  if (tabOutTabs.length > 1) {
    if (countEl) countEl.textContent = tabOutTabs.length;
    banner.style.display = 'flex';
  } else {
    banner.style.display = 'none';
  }
}


/* ----------------------------------------------------------------
   OVERFLOW CHIPS ("+N more" expand button in domain cards)
   ---------------------------------------------------------------- */

function buildOverflowChips(hiddenTabs, urlCounts = {}) {
  const hiddenChips = hiddenTabs.map(tab => {
    const label    = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), '');
    const count    = urlCounts[tab.url] || 1;
    const dupeTag  = count > 1 ? ` <span class="chip-dupe-badge">(${count}x)</span>` : '';
    const chipClass = count > 1 ? ' chip-has-dupes' : '';
    const safeUrl   = (tab.url || '').replace(/"/g, '&quot;');
    const safeTitle = label.replace(/"/g, '&quot;');
    let domain = '';
    try { domain = new URL(tab.url).hostname; } catch {}
    const faviconUrl = domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=16` : '';
    return `<div class="page-chip clickable${chipClass}" data-action="focus-tab" data-tab-url="${safeUrl}" data-tab-id="${tab.id}" title="${safeTitle}">
      ${faviconUrl ? `<img class="chip-favicon" src="${faviconUrl}" alt="" onerror="this.style.display='none'">` : ''}
      <span class="chip-text">${label}</span>${dupeTag}
      <div class="chip-actions">
        <button class="chip-action chip-save" data-action="defer-single-tab" data-tab-url="${safeUrl}" data-tab-title="${safeTitle}" title="Save for later">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" /></svg>
        </button>
        <button class="chip-action chip-close" data-action="close-single-tab" data-tab-url="${safeUrl}" title="Close this tab">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>`;
  }).join('');

  return `
    <div class="page-chips-overflow" style="display:none">${hiddenChips}</div>
    <div class="page-chip page-chip-overflow clickable" data-action="expand-chips">
      <span class="chip-text">+${hiddenTabs.length} more</span>
    </div>`;
}


/* ----------------------------------------------------------------
   DOMAIN CARD RENDERER
   ---------------------------------------------------------------- */

/**
 * renderDomainCard(group, groupIndex)
 *
 * Builds the HTML for one domain group card.
 * group = { domain: string, tabs: [{ url, title, id, windowId, active }] }
 */
function renderDomainCard(group) {
  const tabs      = group.tabs || [];
  const tabCount  = tabs.length;
  const isLanding = group.domain === '__landing-pages__';
  const stableId  = 'domain-' + group.domain.replace(/[^a-z0-9]/g, '-');

  // Count duplicates (exact URL match)
  const urlCounts = {};
  for (const tab of tabs) urlCounts[tab.url] = (urlCounts[tab.url] || 0) + 1;
  const dupeUrls   = Object.entries(urlCounts).filter(([, c]) => c > 1);
  const hasDupes   = dupeUrls.length > 0;
  const totalExtras = dupeUrls.reduce((s, [, c]) => s + c - 1, 0);

  const tabBadge = `<span class="open-tabs-badge">
    ${ICONS.tabs}
    ${tabCount} tab${tabCount !== 1 ? 's' : ''} open
  </span>`;

  const dupeBadge = hasDupes
    ? `<span class="open-tabs-badge" style="color:var(--accent-amber);background:rgba(200,113,58,0.08);">
        ${totalExtras} duplicate${totalExtras !== 1 ? 's' : ''}
      </span>`
    : '';

  // Deduplicate for display: show each URL once, with (Nx) badge if duped
  const seen = new Set();
  const uniqueTabs = [];
  for (const tab of tabs) {
    if (!seen.has(tab.url)) { seen.add(tab.url); uniqueTabs.push(tab); }
  }

  const visibleTabs = uniqueTabs.slice(0, 8);
  const extraCount  = uniqueTabs.length - visibleTabs.length;

  const pageChips = visibleTabs.map(tab => {
    let label = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), group.domain);
    // For localhost tabs, prepend port number so you can tell projects apart
    try {
      const parsed = new URL(tab.url);
      if (parsed.hostname === 'localhost' && parsed.port) label = `${parsed.port} ${label}`;
    } catch {}
    const count    = urlCounts[tab.url];
    const dupeTag  = count > 1 ? ` <span class="chip-dupe-badge">(${count}x)</span>` : '';
    const chipClass = count > 1 ? ' chip-has-dupes' : '';
    const safeUrl   = (tab.url || '').replace(/"/g, '&quot;');
    const safeTitle = label.replace(/"/g, '&quot;');
    let domain = '';
    try { domain = new URL(tab.url).hostname; } catch {}
    const faviconUrl = domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=16` : '';
    return `<div class="page-chip clickable${chipClass}" data-action="focus-tab" data-tab-url="${safeUrl}" data-tab-id="${tab.id}" title="${safeTitle}">
      ${faviconUrl ? `<img class="chip-favicon" src="${faviconUrl}" alt="" onerror="this.style.display='none'">` : ''}
      <span class="chip-text">${label}</span>${dupeTag}
      <div class="chip-actions">
        <button class="chip-action chip-save" data-action="defer-single-tab" data-tab-url="${safeUrl}" data-tab-title="${safeTitle}" title="Save for later">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" /></svg>
        </button>
        <button class="chip-action chip-close" data-action="close-single-tab" data-tab-url="${safeUrl}" title="Close this tab">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>`;
  }).join('') + (extraCount > 0 ? buildOverflowChips(uniqueTabs.slice(8), urlCounts) : '');

  let actionsHtml = `
    <button class="action-btn close-tabs" data-action="close-domain-tabs" data-domain-id="${stableId}">
      ${ICONS.close}
      Close all ${tabCount} tab${tabCount !== 1 ? 's' : ''}
    </button>`;

  if (hasDupes) {
    const dupeUrlsEncoded = dupeUrls.map(([url]) => encodeURIComponent(url)).join(',');
    actionsHtml += `
      <button class="action-btn" data-action="dedup-keep-one" data-dupe-urls="${dupeUrlsEncoded}">
        Close ${totalExtras} duplicate${totalExtras !== 1 ? 's' : ''}
      </button>`;
  }

  return `
    <div class="mission-card domain-card ${hasDupes ? 'has-amber-bar' : 'has-neutral-bar'}" data-domain-id="${stableId}">
      <div class="status-bar"></div>
      <div class="mission-content">
        <div class="mission-top">
          <span class="mission-name">${isLanding ? 'Homepages' : (group.label || friendlyDomain(group.domain))}</span>
          ${tabBadge}
          ${dupeBadge}
        </div>
        <div class="mission-pages">${pageChips}</div>
        <div class="actions">${actionsHtml}</div>
      </div>
      <div class="mission-meta">
        <div class="mission-page-count">${tabCount}</div>
        <div class="mission-page-label">tabs</div>
      </div>
    </div>`;
}


/* ----------------------------------------------------------------
   TAB GROUP CARD RENDERER
   ---------------------------------------------------------------- */

function renderTabGroupCard(group) {
  const tabs      = group.tabs || [];
  const tabCount  = tabs.length;
  const color     = CHROME_GROUP_COLORS[group.color] || CHROME_GROUP_COLORS.grey;
  const stableId  = 'tabgroup-' + String(group.id).replace(/[^a-z0-9]/gi, '-');
  const isUngrouped = group.id === 'ungrouped';

  const urlCounts = {};
  for (const tab of tabs) urlCounts[tab.url] = (urlCounts[tab.url] || 0) + 1;
  const dupeUrls    = Object.entries(urlCounts).filter(([, c]) => c > 1);
  const hasDupes    = dupeUrls.length > 0;
  const totalExtras = dupeUrls.reduce((s, [, c]) => s + c - 1, 0);

  const tabBadge = `<span class="open-tabs-badge">
    ${ICONS.tabs}
    ${tabCount} tab${tabCount !== 1 ? 's' : ''} open
  </span>`;

  const dupeBadge = hasDupes
    ? `<span class="open-tabs-badge" style="color:var(--accent-amber);background:rgba(200,113,58,0.08);">
        ${totalExtras} duplicate${totalExtras !== 1 ? 's' : ''}
      </span>`
    : '';

  const seen = new Set();
  const uniqueTabs = [];
  for (const tab of tabs) {
    if (!seen.has(tab.url)) { seen.add(tab.url); uniqueTabs.push(tab); }
  }

  const visibleTabs = uniqueTabs.slice(0, 8);
  const extraCount  = uniqueTabs.length - visibleTabs.length;

  const pageChips = visibleTabs.map(tab => {
    const label    = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), '');
    const count    = urlCounts[tab.url];
    const dupeTag  = count > 1 ? ` <span class="chip-dupe-badge">(${count}x)</span>` : '';
    const chipClass = count > 1 ? ' chip-has-dupes' : '';
    const safeUrl   = (tab.url || '').replace(/"/g, '&quot;');
    const safeTitle = label.replace(/"/g, '&quot;');
    let domain = '';
    try { domain = new URL(tab.url).hostname; } catch {}
    const faviconUrl = domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=16` : '';
    return `<div class="page-chip clickable${chipClass}" data-action="focus-tab" data-tab-url="${safeUrl}" data-tab-id="${tab.id}" title="${safeTitle}">
      ${faviconUrl ? `<img class="chip-favicon" src="${faviconUrl}" alt="" onerror="this.style.display='none'">` : ''}
      <span class="chip-text">${label}</span>${dupeTag}
      <div class="chip-actions">
        <button class="chip-action chip-save" data-action="defer-single-tab" data-tab-url="${safeUrl}" data-tab-title="${safeTitle}" title="Save for later">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" /></svg>
        </button>
        <button class="chip-action chip-close" data-action="close-single-tab" data-tab-url="${safeUrl}" title="Close this tab">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>`;
  }).join('') + (extraCount > 0 ? buildOverflowChips(uniqueTabs.slice(8), urlCounts) : '');

  let actionsHtml = `
    <button class="action-btn close-tabs" data-action="close-group-tabs" data-group-stable-id="${stableId}">
      ${ICONS.close}
      Close all ${tabCount} tab${tabCount !== 1 ? 's' : ''}
    </button>`;

  if (hasDupes) {
    const dupeUrlsEncoded = dupeUrls.map(([url]) => encodeURIComponent(url)).join(',');
    actionsHtml += `
      <button class="action-btn" data-action="dedup-keep-one" data-dupe-urls="${dupeUrlsEncoded}">
        Close ${totalExtras} duplicate${totalExtras !== 1 ? 's' : ''}
      </button>`;
  }

  const nameStyle = isUngrouped ? 'style="color:var(--muted);font-weight:400;font-style:italic"' : '';

  return `
    <div class="mission-card has-group-color" data-group-stable-id="${stableId}" style="--group-color:${color}">
      <div class="status-bar"></div>
      <div class="mission-content">
        <div class="mission-top">
          <div class="group-color-dot" style="--group-color:${color}"></div>
          <span class="mission-name" ${nameStyle}>${group.name || 'Unnamed'}</span>
          ${tabBadge}
          ${dupeBadge}
        </div>
        <div class="mission-pages">${pageChips}</div>
        <div class="actions">${actionsHtml}</div>
      </div>
    </div>`;
}

/* ----------------------------------------------------------------
   SAVED FOR LATER — Render Checklist Column
   ---------------------------------------------------------------- */

/**
 * renderDeferredColumn()
 *
 * Reads saved tabs from chrome.storage.local and renders the right-side
 * "Saved for Later" checklist column. Shows active items as a checklist
 * and completed items in a collapsible archive.
 */
async function renderDeferredColumn() {
  const column         = document.getElementById('deferredColumn');
  const list           = document.getElementById('deferredList');
  const empty          = document.getElementById('deferredEmpty');
  const countEl        = document.getElementById('deferredCount');
  const archiveEl      = document.getElementById('deferredArchive');
  const archiveCountEl = document.getElementById('archiveCount');
  const archiveList    = document.getElementById('archiveList');

  if (!column) return;

  try {
    const { active, archived } = await getSavedTabs();

    // Hide the entire column if there's nothing to show
    if (active.length === 0 && archived.length === 0) {
      column.style.display = 'none';
      return;
    }

    column.style.display = 'block';

    // Render active checklist items
    if (active.length > 0) {
      countEl.textContent = `${active.length} item${active.length !== 1 ? 's' : ''}`;
      list.innerHTML = active.map(item => renderDeferredItem(item)).join('');
      list.style.display = 'block';
      empty.style.display = 'none';
    } else {
      list.style.display = 'none';
      countEl.textContent = '';
      empty.style.display = 'block';
    }

    // Render archive section
    if (archived.length > 0) {
      archiveCountEl.textContent = `(${archived.length})`;
      archiveList.innerHTML = archived.map(item => renderArchiveItem(item)).join('');
      archiveEl.style.display = 'block';
    } else {
      archiveEl.style.display = 'none';
    }

  } catch (err) {
    console.warn('[tab-out] Could not load saved tabs:', err);
    column.style.display = 'none';
  }
}

/**
 * renderDeferredItem(item)
 *
 * Builds HTML for one active checklist item: checkbox, title link,
 * domain, time ago, dismiss button.
 */
function renderDeferredItem(item) {
  let domain = '';
  try { domain = new URL(item.url).hostname.replace(/^www\./, ''); } catch {}
  const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=16`;
  const ago = timeAgo(item.savedAt);

  return `
    <div class="deferred-item" data-deferred-id="${item.id}">
      <input type="checkbox" class="deferred-checkbox" data-action="check-deferred" data-deferred-id="${item.id}">
      <div class="deferred-info">
        <a href="${item.url}" target="_blank" rel="noopener" class="deferred-title" title="${(item.title || '').replace(/"/g, '&quot;')}">
          <img src="${faviconUrl}" alt="" style="width:14px;height:14px;vertical-align:-2px;margin-right:4px" onerror="this.style.display='none'">${item.title || item.url}
        </a>
        <div class="deferred-meta">
          <span>${domain}</span>
          <span>${ago}</span>
        </div>
      </div>
      <button class="deferred-dismiss" data-action="dismiss-deferred" data-deferred-id="${item.id}" title="Dismiss">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
      </button>
    </div>`;
}

/**
 * renderArchiveItem(item)
 *
 * Builds HTML for one completed/archived item (simpler: just title + date).
 */
function renderArchiveItem(item) {
  const ago = item.completedAt ? timeAgo(item.completedAt) : timeAgo(item.savedAt);
  return `
    <div class="archive-item">
      <a href="${item.url}" target="_blank" rel="noopener" class="archive-item-title" title="${(item.title || '').replace(/"/g, '&quot;')}">
        ${item.title || item.url}
      </a>
      <span class="archive-item-date">${ago}</span>
    </div>`;
}


/* ----------------------------------------------------------------
   SAVED GROUPS — Render
   ---------------------------------------------------------------- */

function renderSavedGroupCard(group) {
  const tabs        = group.tabs || [];
  const color       = CHROME_GROUP_COLORS[group.color] || CHROME_GROUP_COLORS.grey;
  const isOpen      = chromeTabGroups.some(g => g.title === group.name);
  const lastActive  = formatMonthYear(group.updatedAt);
  const description = (group.description || '').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const tabTitles   = tabs.map(t => (t.title || '').toLowerCase()).join(' ').replace(/"/g, '&quot;');

  const openBadge = isOpen ? `<span class="group-open-badge">Open in Chrome</span>` : '';

  const safeId = group.id.replace(/"/g, '&quot;');
  const buildTabChip = tab => {
    const label   = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), '');
    const safeUrl = (tab.url || '').replace(/"/g, '&quot;');
    let domain = '';
    try { domain = new URL(tab.url).hostname; } catch {}
    const faviconUrl = domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=16` : '';
    return `<div class="page-chip clickable" data-action="restore-single-tab" data-group-id="${safeId}" data-tab-url="${safeUrl}" title="Restore this tab">
      ${faviconUrl ? `<img class="chip-favicon" src="${faviconUrl}" alt="" onerror="this.style.display='none'">` : ''}
      <span class="chip-text">${label}</span>
      <div class="chip-actions">
        <button class="chip-action chip-close" data-action="delete-local-tab" data-group-id="${safeId}" data-tab-url="${safeUrl}" title="Remove from group">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>`;
  };

  const visibleTabs = tabs.slice(0, 10);
  const hiddenTabs  = tabs.slice(10);
  const tabRows = visibleTabs.map(buildTabChip).join('') +
    (hiddenTabs.length > 0
      ? `<div class="page-chips-overflow" style="display:none">${hiddenTabs.map(buildTabChip).join('')}</div>
         <div class="page-chip page-chip-overflow clickable" data-action="expand-chips">
           <span class="chip-text">+${hiddenTabs.length} more</span>
         </div>`
      : '');

  const CHEVRON = `<svg class="group-chevron" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>`;

  return `
    <div class="mission-card saved-group-card"
         draggable="true"
         data-local-group-id="${group.id}"
         style="--group-color:${color}"
         data-name="${group.name.toLowerCase().replace(/"/g, '&quot;')}"
         data-desc="${description.toLowerCase()}"
         data-tabs="${tabTitles}">
      <div class="mission-content">
        <div class="mission-top">
          <div class="group-color-dot" style="--group-color:${color}"></div>
          ${isOpen
            ? `<span class="group-name-input" style="cursor:default">${group.name}</span>`
            : `<input class="group-name-input" data-action="rename-local-group" data-group-id="${group.id}" value="${group.name.replace(/"/g, '&quot;')}" spellcheck="false">`
          }
          <span class="open-tabs-badge">${tabs.length} tab${tabs.length !== 1 ? 's' : ''}</span>
          ${openBadge}
          ${lastActive ? `<span class="group-last-active">${lastActive}</span>` : ''}
          ${CHEVRON}
          <div class="mission-top-break"></div>
          <textarea class="group-description" data-action="update-group-description" data-group-id="${group.id}" placeholder="Add a description…" rows="1">${description}</textarea>
        </div>
        <div class="mission-pages">${tabRows}</div>
        <div class="actions">
          <button class="action-btn" data-action="restore-group" data-group-id="${group.id}">
            Resume
          </button>
          <button class="action-btn danger" data-action="delete-local-group" data-group-id="${group.id}">
            Delete group
          </button>
        </div>
      </div>
    </div>`;
}

function renderFolderSection(folder, folderGroups) {
  const CHEVRON = `<svg class="folder-chevron" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>`;
  const isPanel    = document.body.classList.contains('is-panel');
  const isCollapsed = isPanel ? !!folder.collapsed : collapsedFolderIds.has(folder.id);
  const safeName = folder.name.replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const cards = folderGroups.map(g => renderSavedGroupCard(g)).join('');
  return `
    <div class="folder-section${isCollapsed ? ' collapsed' : ''}" draggable="true" data-folder-id="${folder.id}">
      <div class="folder-header" data-action="toggle-folder" data-folder-id="${folder.id}">
        <input class="folder-name-input" data-action="rename-folder" data-folder-id="${folder.id}" value="${safeName}" spellcheck="false">
        <span class="folder-count">${folderGroups.length} group${folderGroups.length !== 1 ? 's' : ''}</span>
        ${CHEVRON}
      </div>
      <div class="folder-groups${isCollapsed ? ' collapsed' : ''}" data-folder-id="${folder.id}">
        ${cards}
      </div>
    </div>`;
}

async function renderSavedGroupsSection() {
  const section    = document.getElementById('savedGroupsSection');
  const missionsEl = document.getElementById('savedGroupsMissions');
  const countEl    = document.getElementById('savedGroupsSectionCount');
  if (!section) return;

  await fetchOpenTabs();

  const { localGroups = [], localGroupsOrder = [], folders = [], foldersOrder = [] } = await chrome.storage.local.get(['localGroups', 'localGroupsOrder', 'folders', 'foldersOrder']);
  if (foldersOrder.length > 0) {
    const pos = new Map(foldersOrder.map((id, i) => [id, i]));
    folders.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : Infinity) - (pos.has(b.id) ? pos.get(b.id) : Infinity));
  }
  const groups = localGroups.filter(g => g.tabs && g.tabs.length > 0);

  if (groups.length === 0) {
    section.style.display = 'none';
    return;
  }

  if (localGroupsOrder.length > 0) {
    const pos = new Map(localGroupsOrder.map((id, i) => [id, i]));
    groups.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : Infinity) - (pos.has(b.id) ? pos.get(b.id) : Infinity));
  } else {
    groups.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  }
  savedFolderCount = folders.length;
  const folderText = savedFolderCount ? `${savedFolderCount} folder${savedFolderCount !== 1 ? 's' : ''} · ` : '';
  countEl.textContent = `${folderText}${groups.length} group${groups.length !== 1 ? 's' : ''}`;

  // Partition groups into ungrouped and per-folder buckets
  const folderIds  = new Set(folders.map(f => f.id));
  const ungrouped  = groups.filter(g => !g.folderId || !folderIds.has(g.folderId));
  const byFolder   = new Map(folders.map(f => [f.id, []]));
  groups.filter(g => g.folderId && byFolder.has(g.folderId)).forEach(g => byFolder.get(g.folderId).push(g));

  missionsEl.innerHTML =
    ungrouped.map(g => renderSavedGroupCard(g)).join('') +
    folders.map(f => renderFolderSection(f, byFolder.get(f.id) || [])).join('');

  // Apply collapse state from authoritative Sets (never read from DOM)
  const isPanel = document.body.classList.contains('is-panel');
  document.querySelectorAll('#savedGroupsMissions .saved-group-card').forEach(el => {
    const id = el.dataset.localGroupId;
    if (isPanel) {
      if (!expandedGroupIds.has(id)) el.classList.add('collapsed');
    } else {
      if (collapsedGroupIds.has(id)) el.classList.add('collapsed');
    }
  });

  section.style.display = 'block';

  restoreExpandedOverflow(section);

  // Re-apply search filter if one is active
  applyGroupSearch();
}

/* ----------------------------------------------------------------
   MAIN DASHBOARD RENDERER
   ---------------------------------------------------------------- */

/**
 * renderStaticDashboard()
 *
 * The main render function:
 * 1. Paints greeting + date
 * 2. Fetches open tabs via chrome.tabs.query()
 * 3. Groups tabs by domain (with landing pages pulled out to their own group)
 * 4. Renders domain cards
 * 5. Updates footer stats
 * 6. Renders the "Saved for Later" checklist
 */
async function renderStaticDashboard({ savedGroups = true } = {}) {
  // --- Header ---
  const greetingEl = document.getElementById('greeting');
  const dateEl     = document.getElementById('dateDisplay');
  if (greetingEl) greetingEl.textContent = getGreeting();
  if (dateEl)     dateEl.textContent     = getDateDisplay();

  // --- Fetch tabs ---
  await fetchOpenTabs();
  const realTabs = getRealTabs();

  // --- Group tabs by domain ---
  // Landing pages (Gmail inbox, Twitter home, etc.) get their own special group
  // so they can be closed together without affecting content tabs on the same domain.
  const LANDING_PAGE_PATTERNS = [
    { hostname: 'mail.google.com', test: (p, h) =>
        !h.includes('#inbox/') && !h.includes('#sent/') && !h.includes('#search/') },
    { hostname: 'x.com',               pathExact: ['/home'] },
    { hostname: 'www.linkedin.com',    pathExact: ['/'] },
    { hostname: 'github.com',          pathExact: ['/'] },
    { hostname: 'www.youtube.com',     pathExact: ['/'] },
    // Merge personal patterns from config.local.js (if it exists)
    ...(typeof LOCAL_LANDING_PAGE_PATTERNS !== 'undefined' ? LOCAL_LANDING_PAGE_PATTERNS : []),
  ];

  function isLandingPage(url) {
    try {
      const parsed = new URL(url);
      return LANDING_PAGE_PATTERNS.some(p => {
        // Support both exact hostname and suffix matching (for wildcard subdomains)
        const hostnameMatch = p.hostname
          ? parsed.hostname === p.hostname
          : p.hostnameEndsWith
            ? parsed.hostname.endsWith(p.hostnameEndsWith)
            : false;
        if (!hostnameMatch) return false;
        if (p.test)       return p.test(parsed.pathname, url);
        if (p.pathPrefix) return parsed.pathname.startsWith(p.pathPrefix);
        if (p.pathExact)  return p.pathExact.includes(parsed.pathname);
        return parsed.pathname === '/';
      });
    } catch { return false; }
  }

  domainGroups = [];
  const groupMap    = {};
  const landingTabs = [];

  // Custom group rules from config.local.js (if any)
  const customGroups = typeof LOCAL_CUSTOM_GROUPS !== 'undefined' ? LOCAL_CUSTOM_GROUPS : [];

  // Check if a URL matches a custom group rule; returns the rule or null
  function matchCustomGroup(url) {
    try {
      const parsed = new URL(url);
      return customGroups.find(r => {
        const hostMatch = r.hostname
          ? parsed.hostname === r.hostname
          : r.hostnameEndsWith
            ? parsed.hostname.endsWith(r.hostnameEndsWith)
            : false;
        if (!hostMatch) return false;
        if (r.pathPrefix) return parsed.pathname.startsWith(r.pathPrefix);
        return true; // hostname matched, no path filter
      }) || null;
    } catch { return null; }
  }

  for (const tab of realTabs) {
    try {
      if (isLandingPage(tab.url)) {
        landingTabs.push(tab);
        continue;
      }

      // Check custom group rules first (e.g. merge subdomains, split by path)
      const customRule = matchCustomGroup(tab.url);
      if (customRule) {
        const key = customRule.groupKey;
        if (!groupMap[key]) groupMap[key] = { domain: key, label: customRule.groupLabel, tabs: [] };
        groupMap[key].tabs.push(tab);
        continue;
      }

      let hostname;
      if (tab.url && tab.url.startsWith('file://')) {
        hostname = 'local-files';
      } else {
        hostname = new URL(tab.url).hostname;
      }
      if (!hostname) continue;

      if (!groupMap[hostname]) groupMap[hostname] = { domain: hostname, tabs: [] };
      groupMap[hostname].tabs.push(tab);
    } catch {
      // Skip malformed URLs
    }
  }

  if (landingTabs.length > 0) {
    groupMap['__landing-pages__'] = { domain: '__landing-pages__', tabs: landingTabs };
  }

  // Sort: landing pages first, then domains from landing page sites, then by tab count
  // Collect exact hostnames and suffix patterns for priority sorting
  const landingHostnames = new Set(LANDING_PAGE_PATTERNS.map(p => p.hostname).filter(Boolean));
  const landingSuffixes = LANDING_PAGE_PATTERNS.map(p => p.hostnameEndsWith).filter(Boolean);
  function isLandingDomain(domain) {
    if (landingHostnames.has(domain)) return true;
    return landingSuffixes.some(s => domain.endsWith(s));
  }
  domainGroups = Object.values(groupMap).sort((a, b) => {
    const aIsLanding = a.domain === '__landing-pages__';
    const bIsLanding = b.domain === '__landing-pages__';
    if (aIsLanding !== bIsLanding) return aIsLanding ? -1 : 1;

    const aIsPriority = isLandingDomain(a.domain);
    const bIsPriority = isLandingDomain(b.domain);
    if (aIsPriority !== bIsPriority) return aIsPriority ? -1 : 1;

    return b.tabs.length - a.tabs.length;
  });

  // --- Sync toggle button state ---
  document.querySelectorAll('.toggle-opt').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === viewMode);
  });

  // --- Render cards ---
  const openTabsSection      = document.getElementById('openTabsSection');
  const openTabsMissionsEl   = document.getElementById('openTabsMissions');
  const openTabsSectionCount = document.getElementById('openTabsSectionCount');
  const openTabsSectionTitle = document.getElementById('openTabsSectionTitle');

  if (viewMode === 'groups') {
    // Build tab group cards
    const groupMap = {};
    for (const tg of chromeTabGroups) {
      groupMap[tg.id] = { id: tg.id, name: tg.title, color: tg.color, tabs: [] };
    }
    const ungroupedTabs = [];
    for (const tab of realTabs) {
      if (tab.groupId && tab.groupId !== -1 && groupMap[tab.groupId]) {
        groupMap[tab.groupId].tabs.push(tab);
      } else {
        ungroupedTabs.push(tab);
      }
    }
    tabGroupCards = Object.values(groupMap).filter(g => g.tabs.length > 0);
    tabGroupCards.sort((a, b) => b.tabs.length - a.tabs.length);
    if (ungroupedTabs.length > 0) {
      tabGroupCards.push({ id: 'ungrouped', name: 'Ungrouped', color: 'grey', tabs: ungroupedTabs });
    }

    // Always keep openTabsSection visible — savedGroupsSection is a child of it.
    // Only show/hide the open-tabs-specific inner content.
    const openTabsHeader = openTabsSection?.querySelector('.section-header');
    if (tabGroupCards.length > 0 && openTabsSection) {
      openTabsSectionCount.innerHTML = `${tabGroupCards.length} group${tabGroupCards.length !== 1 ? 's' : ''} &nbsp;&middot;&nbsp; <button class="action-btn close-tabs" data-action="close-all-open-tabs" style="font-size:11px;padding:3px 10px;">${ICONS.close} Close all ${realTabs.length} tabs</button>`;
      openTabsMissionsEl.innerHTML = tabGroupCards.map(g => renderTabGroupCard(g)).join('');
      restoreExpandedOverflow(openTabsMissionsEl);
      if (openTabsHeader) openTabsHeader.style.display = '';
      openTabsMissionsEl.style.display = '';
    } else if (openTabsSection) {
      if (openTabsHeader) openTabsHeader.style.display = 'none';
      openTabsMissionsEl.style.display = 'none';
    }
    if (openTabsSection) openTabsSection.style.display = 'block';
  } else {
    const openTabsHeader = openTabsSection?.querySelector('.section-header');
    if (domainGroups.length > 0 && openTabsSection) {
      openTabsSectionCount.innerHTML = `${domainGroups.length} domain${domainGroups.length !== 1 ? 's' : ''} &nbsp;&middot;&nbsp; <button class="action-btn close-tabs" data-action="close-all-open-tabs" style="font-size:11px;padding:3px 10px;">${ICONS.close} Close all ${realTabs.length} tabs</button>`;
      openTabsMissionsEl.innerHTML = domainGroups.map(g => renderDomainCard(g)).join('');
      restoreExpandedOverflow(openTabsMissionsEl);
      if (openTabsHeader) openTabsHeader.style.display = '';
      openTabsMissionsEl.style.display = '';
    } else if (openTabsSection) {
      if (openTabsHeader) openTabsHeader.style.display = 'none';
      openTabsMissionsEl.style.display = 'none';
    }
    if (openTabsSection) openTabsSection.style.display = 'block';
  }

  // --- Footer stats ---
  const statTabs = document.getElementById('statTabs');
  if (statTabs) statTabs.textContent = openTabs.length;

  // --- Check for duplicate Tab Out tabs ---
  checkTabOutDupes();

  if (savedGroups) {
    // --- Render saved groups section ---
    await renderSavedGroupsSection();

    // --- Render "Saved for Later" column ---
    await renderDeferredColumn();
  }
}

async function renderDashboard() {
  const { tabOutViewMode } = await chrome.storage.local.get('tabOutViewMode');
  if (tabOutViewMode) viewMode = tabOutViewMode;
  await renderStaticDashboard();
}


/* ----------------------------------------------------------------
   EVENT HANDLERS — using event delegation

   One listener on document handles ALL button clicks.
   Think of it as one security guard watching the whole building
   instead of one per door.
   ---------------------------------------------------------------- */

document.addEventListener('click', async (e) => {
  // Walk up the DOM to find the nearest element with data-action
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;

  const action = actionEl.dataset.action;

  // ---- Close duplicate Tab Out tabs ----
  if (action === 'close-tabout-dupes') {
    await closeTabOutDupes();
    playCloseSound();
    const banner = document.getElementById('tabOutDupeBanner');
    if (banner) {
      banner.style.transition = 'opacity 0.4s';
      banner.style.opacity = '0';
      setTimeout(() => { banner.style.display = 'none'; banner.style.opacity = '1'; }, 400);
    }
    showToast('Closed extra Tab Out tabs');
    return;
  }

  const card = actionEl.closest('.mission-card');

  // ---- Expand overflow chips ("+N more") ----
  if (action === 'expand-chips') {
    const card = actionEl.closest('.mission-card, .saved-group-card');
    const cardId = card?.dataset.domainId || card?.dataset.groupStableId || card?.dataset.localGroupId;
    const overflowContainer = actionEl.parentElement.querySelector('.page-chips-overflow');
    if (overflowContainer) {
      overflowContainer.style.display = 'contents';
      actionEl.remove();
      if (cardId) expandedOverflowIds.add(cardId);
    }
    return;
  }

  // ---- Focus a specific tab ----
  if (action === 'focus-tab') {
    const tabUrl = actionEl.dataset.tabUrl;
    if (tabUrl) await focusTab(tabUrl);
    return;
  }

  // ---- Close a single tab ----
  if (action === 'close-single-tab') {
    e.stopPropagation(); // don't trigger parent chip's focus-tab
    const tabUrl = actionEl.dataset.tabUrl;
    if (!tabUrl) return;

    // Close the tab in Chrome directly
    const allTabs = await chrome.tabs.query({});
    const match   = allTabs.find(t => t.url === tabUrl);
    if (match) await chrome.tabs.remove(match.id);
    await fetchOpenTabs();

    playCloseSound();

    // Animate the chip row out
    const chip = actionEl.closest('.page-chip');
    if (chip) {
      const rect = chip.getBoundingClientRect();
      shootConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
      chip.style.transition = 'opacity 0.2s, transform 0.2s';
      chip.style.opacity    = '0';
      chip.style.transform  = 'scale(0.8)';
      setTimeout(() => {
        chip.remove();
        // If the card now has no open-tab chips, remove it too.
        // Scoped to #openTabsMissions to avoid matching saved group cards
        // (which also use .mission-card but have different chip actions).
        document.querySelectorAll('#openTabsMissions .mission-card').forEach(c => {
          if (c.querySelectorAll('.page-chip[data-action="focus-tab"]').length === 0) {
            animateCardOut(c);
          }
        });
      }, 200);
    }

    // Update footer
    const statTabs = document.getElementById('statTabs');
    if (statTabs) statTabs.textContent = openTabs.length;

    showToast('Tab closed');
    return;
  }

  // ---- Save a single tab for later (then close it) ----
  if (action === 'defer-single-tab') {
    e.stopPropagation();
    const tabUrl   = actionEl.dataset.tabUrl;
    const tabTitle = actionEl.dataset.tabTitle || tabUrl;
    if (!tabUrl) return;

    // Save to chrome.storage.local
    try {
      await saveTabForLater({ url: tabUrl, title: tabTitle });
    } catch (err) {
      console.error('[tab-out] Failed to save tab:', err);
      showToast('Failed to save tab');
      return;
    }

    // Close the tab in Chrome
    const allTabs = await chrome.tabs.query({});
    const match   = allTabs.find(t => t.url === tabUrl);
    if (match) await chrome.tabs.remove(match.id);
    await fetchOpenTabs();

    // Animate chip out
    const chip = actionEl.closest('.page-chip');
    if (chip) {
      chip.style.transition = 'opacity 0.2s, transform 0.2s';
      chip.style.opacity    = '0';
      chip.style.transform  = 'scale(0.8)';
      setTimeout(() => chip.remove(), 200);
    }

    showToast('Saved for later');
    await renderDeferredColumn();
    return;
  }

  // ---- Check off a saved tab (moves it to archive) ----
  if (action === 'check-deferred') {
    const id = actionEl.dataset.deferredId;
    if (!id) return;

    await checkOffSavedTab(id);

    // Animate: strikethrough first, then slide out
    const item = actionEl.closest('.deferred-item');
    if (item) {
      item.classList.add('checked');
      setTimeout(() => {
        item.classList.add('removing');
        setTimeout(() => {
          item.remove();
          renderDeferredColumn(); // refresh counts and archive
        }, 300);
      }, 800);
    }
    return;
  }

  // ---- Dismiss a saved tab (removes it entirely) ----
  if (action === 'dismiss-deferred') {
    const id = actionEl.dataset.deferredId;
    if (!id) return;

    await dismissSavedTab(id);

    const item = actionEl.closest('.deferred-item');
    if (item) {
      item.classList.add('removing');
      setTimeout(() => {
        item.remove();
        renderDeferredColumn();
      }, 300);
    }
    return;
  }

  // ---- Close all tabs in a domain group ----
  if (action === 'close-domain-tabs') {
    const domainId = actionEl.dataset.domainId;
    const group    = domainGroups.find(g => {
      return 'domain-' + g.domain.replace(/[^a-z0-9]/g, '-') === domainId;
    });
    if (!group) return;

    const urls      = group.tabs.map(t => t.url);
    // Landing pages and custom groups (whose domain key isn't a real hostname)
    // must use exact URL matching to avoid closing unrelated tabs
    const useExact  = group.domain === '__landing-pages__' || !!group.label;

    if (useExact) {
      await closeTabsExact(urls);
    } else {
      await closeTabsByUrls(urls);
    }

    if (card) {
      playCloseSound();
      animateCardOut(card);
    }

    // Remove from in-memory groups
    const idx = domainGroups.indexOf(group);
    if (idx !== -1) domainGroups.splice(idx, 1);
    expandedOverflowIds.delete(stableId);

    const groupLabel = group.domain === '__landing-pages__' ? 'Homepages' : (group.label || friendlyDomain(group.domain));
    showToast(`Closed ${urls.length} tab${urls.length !== 1 ? 's' : ''} from ${groupLabel}`);

    const statTabs = document.getElementById('statTabs');
    if (statTabs) statTabs.textContent = openTabs.length;
    return;
  }

  // ---- Close duplicates, keep one copy ----
  if (action === 'dedup-keep-one') {
    const urlsEncoded = actionEl.dataset.dupeUrls || '';
    const urls = urlsEncoded.split(',').map(u => decodeURIComponent(u)).filter(Boolean);
    if (urls.length === 0) return;

    await closeDuplicateTabs(urls, true);
    playCloseSound();

    // Hide the dedup button
    actionEl.style.transition = 'opacity 0.2s';
    actionEl.style.opacity    = '0';
    setTimeout(() => actionEl.remove(), 200);

    // Remove dupe badges from the card
    if (card) {
      card.querySelectorAll('.chip-dupe-badge').forEach(b => {
        b.style.transition = 'opacity 0.2s';
        b.style.opacity    = '0';
        setTimeout(() => b.remove(), 200);
      });
      card.querySelectorAll('.open-tabs-badge').forEach(badge => {
        if (badge.textContent.includes('duplicate')) {
          badge.style.transition = 'opacity 0.2s';
          badge.style.opacity    = '0';
          setTimeout(() => badge.remove(), 200);
        }
      });
      card.classList.remove('has-amber-bar');
      card.classList.add('has-neutral-bar');
    }

    showToast('Closed duplicates, kept one copy each');
    return;
  }

  // ---- Restore all tabs in a saved local group ----
  if (action === 'restore-group') {
    const groupId = actionEl.dataset.groupId;
    await restoreGroup(groupId);
    showToast('Group restored');
    return;
  }

  // ---- Restore a single tab from a saved local group ----
  if (action === 'restore-single-tab') {
    e.stopPropagation();
    await restoreSingleTab(actionEl.dataset.groupId, actionEl.dataset.tabUrl);
    return;
  }

  // ---- Delete a single tab from a saved local group ----
  if (action === 'delete-local-tab') {
    e.stopPropagation();
    await deleteTabFromLocalGroup(actionEl.dataset.groupId, actionEl.dataset.tabUrl);
    const chip = actionEl.closest('.page-chip');
    if (chip) {
      chip.style.transition = 'opacity 0.2s, transform 0.2s';
      chip.style.opacity    = '0';
      chip.style.transform  = 'scale(0.9)';
      setTimeout(() => {
        chip.remove();
        const parentCard = actionEl.closest('.mission-card');
        if (parentCard && parentCard.querySelectorAll('.page-chip').length === 0) {
          animateCardOut(parentCard);
        }
      }, 200);
    }
    return;
  }

  // ---- Delete an entire saved local group ----
  if (action === 'delete-local-group') {
    await deleteLocalGroup(actionEl.dataset.groupId);
    if (card) animateCardOut(card);
    showToast('Group deleted');
    return;
  }

  // ---- Close all tabs in a Chrome tab group ----
  if (action === 'close-group-tabs') {
    const stableId = actionEl.dataset.groupStableId;
    const group    = tabGroupCards.find(g => 'tabgroup-' + String(g.id).replace(/[^a-z0-9]/gi, '-') === stableId);
    if (!group) return;

    const tabIds = group.tabs.map(t => t.id).filter(Boolean);
    if (tabIds.length > 0) await chrome.tabs.remove(tabIds);
    await fetchOpenTabs();

    if (card) {
      playCloseSound();
      animateCardOut(card);
    }

    const idx = tabGroupCards.indexOf(group);
    if (idx !== -1) tabGroupCards.splice(idx, 1);

    showToast(`Closed ${group.tabs.length} tab${group.tabs.length !== 1 ? 's' : ''} from ${group.name || 'group'}`);
    const statTabs = document.getElementById('statTabs');
    if (statTabs) statTabs.textContent = openTabs.length;
    return;
  }

  // ---- Create a new folder ----
  if (action === 'create-folder') {
    const name = window.prompt('Folder name:');
    if (!name?.trim()) return;
    const { folders = [] } = await chrome.storage.local.get('folders');
    folders.push({ id: Date.now().toString() + Math.random().toString(36).slice(2), name: name.trim(), collapsed: false });
    await chrome.storage.local.set({ folders });
    return;
  }

  // ---- Toggle folder collapse ----
  if (action === 'toggle-folder') {
    if (e.target.closest('[data-action="delete-folder"]')) return;
    const folderId = actionEl.dataset.folderId;
    const isPanel  = document.body.classList.contains('is-panel');
    if (isPanel) {
      const { folders = [] } = await chrome.storage.local.get('folders');
      const folder = folders.find(f => f.id === folderId);
      if (!folder) return;
      folder.collapsed = !folder.collapsed;
      await chrome.storage.local.set({ folders });
    } else {
      const sectionEl = document.querySelector(`.folder-section[data-folder-id="${folderId}"]`);
      if (!sectionEl) return;
      const groupsEl = sectionEl.querySelector('.folder-groups');
      if (collapsedFolderIds.has(folderId)) {
        collapsedFolderIds.delete(folderId);
        sectionEl.classList.remove('collapsed');
        if (groupsEl) groupsEl.classList.remove('collapsed');
      } else {
        collapsedFolderIds.add(folderId);
        sectionEl.classList.add('collapsed');
        if (groupsEl) groupsEl.classList.add('collapsed');
      }
    }
    return;
  }

  // ---- Close ALL open tabs ----
  if (action === 'close-all-open-tabs') {
    const allUrls = openTabs
      .filter(t => t.url && !t.url.startsWith('chrome') && !t.url.startsWith('about:'))
      .map(t => t.url);
    await closeTabsByUrls(allUrls);
    playCloseSound();

    document.querySelectorAll('#openTabsMissions .mission-card').forEach(c => {
      shootConfetti(
        c.getBoundingClientRect().left + c.offsetWidth / 2,
        c.getBoundingClientRect().top  + c.offsetHeight / 2
      );
      animateCardOut(c);
    });

    showToast('All tabs closed. Fresh start.');
    return;
  }
});

// ---- Saved groups search ----
function applyGroupSearch() {
  const searchEl = document.getElementById('savedGroupsSearch');
  if (!searchEl) return;
  const q       = searchEl.value.trim().toLowerCase();
  const cards   = document.querySelectorAll('#savedGroupsMissions .saved-group-card');
  const noRes   = document.getElementById('savedGroupsNoResults');
  const countEl = document.getElementById('savedGroupsSectionCount');

  if (!q) {
    // Restore all chips; collapse state comes from the authoritative Set for the current mode
    const isPanel = document.body.classList.contains('is-panel');
    cards.forEach(card => {
      card.style.display = '';
      card.querySelectorAll('.page-chip').forEach(chip => chip.style.display = '');
      const id = card.dataset.localGroupId;
      if (isPanel) {
        if (expandedGroupIds.has(id)) card.classList.remove('collapsed');
        else card.classList.add('collapsed');
      } else {
        if (collapsedGroupIds.has(id)) card.classList.add('collapsed');
        else card.classList.remove('collapsed');
      }
    });
    // Restore folder sections and their collapsed state
    document.querySelectorAll('#savedGroupsMissions .folder-section').forEach(f => {
      f.style.display = '';
      const groups = f.querySelector('.folder-groups');
      if (groups) groups.style.display = '';
    });
    const ft = savedFolderCount ? `${savedFolderCount} folder${savedFolderCount !== 1 ? 's' : ''} · ` : '';
    if (countEl) countEl.textContent = `${ft}${cards.length} group${cards.length !== 1 ? 's' : ''}`;
    if (noRes)   noRes.style.display = 'none';
    return;
  }

  // When searching, expand all folder groups so cards are visible
  document.querySelectorAll('#savedGroupsMissions .folder-groups').forEach(fg => {
    fg.style.display = '';
  });

  let visible = 0;
  cards.forEach(card => {
    const nameText = (card.dataset.name || '').toLowerCase();
    const descText = (card.dataset.desc || '').toLowerCase();
    let matchCount = 0;
    card.querySelectorAll('.page-chip').forEach(chip => {
      const text    = (chip.querySelector('.chip-text')?.textContent || '').toLowerCase();
      const url     = (chip.dataset.tabUrl || '').toLowerCase();
      const matches = text.includes(q) || url.includes(q);
      chip.style.display = matches ? '' : 'none';
      if (matches) matchCount++;
    });
    const cardMatches = matchCount > 0 || nameText.includes(q) || descText.includes(q);
    if (cardMatches) {
      card.style.display = '';
      card.classList.remove('collapsed');
      visible++;
    } else {
      card.style.display = 'none';
    }
  });

  // Hide folder sections where all cards are hidden
  document.querySelectorAll('#savedGroupsMissions .folder-section').forEach(f => {
    const hasVisible = [...f.querySelectorAll('.saved-group-card')].some(c => c.style.display !== 'none');
    f.style.display = hasVisible ? '' : 'none';
  });

  const ft = savedFolderCount ? `${savedFolderCount} folder${savedFolderCount !== 1 ? 's' : ''} · ` : '';
  if (countEl) countEl.textContent = `${ft}${visible} group${visible !== 1 ? 's' : ''}`;
  if (noRes)   noRes.style.display = visible === 0 ? 'block' : 'none';
}

document.addEventListener('input', (e) => {
  if (e.target.id !== 'savedGroupsSearch') return;
  applyGroupSearch();
});

// ---- Toggle saved group card collapse ----
document.addEventListener('click', (e) => {
  if (e.target.closest('.group-description')) return;
  if (e.target.closest('.group-name-input'))  return;
  const top = e.target.closest('.saved-group-card .mission-top');
  if (!top) return;
  const card = top.closest('.saved-group-card');
  const id   = card.dataset.localGroupId;
  const isPanel = document.body.classList.contains('is-panel');
  card.classList.toggle('collapsed');
  if (card.classList.contains('collapsed')) {
    if (isPanel) expandedGroupIds.delete(id);
    else collapsedGroupIds.add(id);
  } else {
    if (isPanel) expandedGroupIds.add(id);
    else collapsedGroupIds.delete(id);
  }
});

// ---- Drag-to-reorder saved groups and folders ----
let dragSrcCard   = null;
let dragSrcFolder = null;

document.addEventListener('dragstart', (e) => {
  // Card drag takes priority (cards inside folders are also inside .folder-section)
  const card = e.target.closest('.saved-group-card');
  if (card) {
    dragSrcCard = card;
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    return;
  }
  const folder = e.target.closest('.folder-section');
  if (folder) {
    dragSrcFolder = folder;
    folder.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  }
});

document.addEventListener('dragend', (e) => {
  const card = e.target.closest('.saved-group-card');
  if (card) card.classList.remove('dragging');
  const folder = e.target.closest('.folder-section');
  if (folder) folder.classList.remove('dragging');
  clearDropIndicators();
  dragSrcCard   = null;
  dragSrcFolder = null;
});

function clearDropIndicators() {
  document.querySelectorAll('.saved-group-card.drop-before, .saved-group-card.drop-after')
    .forEach(c => c.classList.remove('drop-before', 'drop-after'));
  document.querySelectorAll('.folder-section.folder-drop-target, .folder-section.folder-drop-before, .folder-section.folder-drop-after')
    .forEach(el => el.classList.remove('folder-drop-target', 'folder-drop-before', 'folder-drop-after'));
}

function isUpperHalf(e, el) {
  const { top, height } = el.getBoundingClientRect();
  return e.clientY < top + height / 2;
}

document.addEventListener('dragover', (e) => {
  // Folder reorder
  if (dragSrcFolder) {
    const targetFolder = e.target.closest('.folder-section');
    if (targetFolder && targetFolder !== dragSrcFolder) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clearDropIndicators();
      targetFolder.classList.add(isUpperHalf(e, targetFolder) ? 'folder-drop-before' : 'folder-drop-after');
    }
    return;
  }

  if (!dragSrcCard) return;

  // Drop onto folder header to assign group to folder
  const folderHeader = e.target.closest('.folder-header');
  if (folderHeader) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDropIndicators();
    folderHeader.closest('.folder-section').classList.add('folder-drop-target');
    return;
  }

  const card = e.target.closest('.saved-group-card');
  if (!card || card === dragSrcCard) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  clearDropIndicators();
  card.classList.add(isUpperHalf(e, card) ? 'drop-before' : 'drop-after');
});

document.addEventListener('drop', async (e) => {
  // Folder reorder
  if (dragSrcFolder) {
    const targetFolder = e.target.closest('.folder-section');
    clearDropIndicators();
    if (!targetFolder || targetFolder === dragSrcFolder) return;
    e.preventDefault();
    if (isUpperHalf(e, targetFolder)) {
      targetFolder.before(dragSrcFolder);
    } else {
      targetFolder.after(dragSrcFolder);
    }
    const container = document.getElementById('savedGroupsMissions');
    const order = [...container.querySelectorAll(':scope > .folder-section')].map(f => f.dataset.folderId);
    await chrome.storage.local.set({ foldersOrder: order });
    return;
  }

  if (!dragSrcCard) { clearDropIndicators(); return; }

  // Drop onto folder header — assign group to that folder
  const folderTarget = e.target.closest('.folder-header');
  if (folderTarget) {
    clearDropIndicators();
    e.preventDefault();
    const folderId = folderTarget.dataset.folderId;
    const groupId  = dragSrcCard.dataset.localGroupId;
    const { localGroups = [] } = await chrome.storage.local.get('localGroups');
    const group = localGroups.find(g => g.id === groupId);
    if (group) { group.folderId = folderId; await chrome.storage.local.set({ localGroups }); }
    return;
  }

  const target = e.target.closest('.saved-group-card');
  clearDropIndicators();
  if (!target || target === dragSrcCard) return;
  e.preventDefault();

  if (isUpperHalf(e, target)) {
    target.before(dragSrcCard);
  } else {
    target.after(dragSrcCard);
  }

  const container = document.getElementById('savedGroupsMissions');
  const order = [...container.querySelectorAll('.saved-group-card')].map(c => c.dataset.localGroupId);
  await chrome.storage.local.set({ localGroupsOrder: order });
});

// ---- Enter on description field saves and exits ----
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.group-description')) {
    e.preventDefault();
    e.target.blur();
  }
});

// ---- Save group description on blur ----
document.addEventListener('focusout', async (e) => {
  if (!e.target.matches('.group-description[data-action="update-group-description"]')) return;
  const groupId = e.target.dataset.groupId;
  if (!groupId) return;
  await updateLocalGroupDescription(groupId, e.target.value.trim());
  // Update data-desc so search stays accurate
  const card = e.target.closest('.saved-group-card');
  if (card) card.dataset.desc = e.target.value.trim().toLowerCase();
});

// ---- Rename local group ----

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.group-name-input')) {
    e.preventDefault();
    e.target.blur();
  }
});

document.addEventListener('focusout', async (e) => {
  if (!e.target.matches('.group-name-input[data-action="rename-local-group"]')) return;
  const groupId = e.target.dataset.groupId;
  const newName = e.target.value.trim();
  if (!groupId || !newName) return;

  const { localGroups = [] } = await chrome.storage.local.get('localGroups');
  const group = localGroups.find(g => g.id === groupId);
  if (!group || group.name === newName) return;

  group.name = newName;
  group.updatedAt = new Date().toISOString();
  await chrome.storage.local.set({ localGroups });

  // Update data-name for search
  const card = e.target.closest('.saved-group-card');
  if (card) card.dataset.name = newName.toLowerCase();
});

// ---- Rename folder ----
document.addEventListener('click', (e) => {
  if (e.target.matches('.folder-name-input')) e.stopPropagation(); // don't toggle collapse
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.folder-name-input')) {
    e.preventDefault();
    e.target.blur();
  }
});

document.addEventListener('focusout', async (e) => {
  if (!e.target.matches('.folder-name-input[data-action="rename-folder"]')) return;
  const folderId = e.target.dataset.folderId;
  const newName  = e.target.value.trim();
  if (!folderId || !newName) return;

  const { folders = [] } = await chrome.storage.local.get('folders');
  const folder = folders.find(f => f.id === folderId);
  if (!folder || folder.name === newName) return;

  folder.name = newName;
  await chrome.storage.local.set({ folders });
});

// ---- Domains / Groups view toggle ----
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.toggle-opt');
  if (!btn) return;
  const newView = btn.dataset.view;
  if (!newView || newView === viewMode) return;

  viewMode = newView;
  await chrome.storage.local.set({ tabOutViewMode: viewMode });
  await renderStaticDashboard();
});

// ---- Archive toggle — expand/collapse the archive section ----
document.addEventListener('click', (e) => {
  const toggle = e.target.closest('#archiveToggle');
  if (!toggle) return;

  toggle.classList.toggle('open');
  const body = document.getElementById('archiveBody');
  if (body) {
    body.style.display = body.style.display === 'none' ? 'block' : 'none';
  }
});

// ---- Archive search — filter archived items as user types ----
document.addEventListener('input', async (e) => {
  if (e.target.id !== 'archiveSearch') return;

  const q = e.target.value.trim().toLowerCase();
  const archiveList = document.getElementById('archiveList');
  if (!archiveList) return;

  try {
    const { archived } = await getSavedTabs();

    if (q.length < 2) {
      // Show all archived items
      archiveList.innerHTML = archived.map(item => renderArchiveItem(item)).join('');
      return;
    }

    // Filter by title or URL containing the query string
    const results = archived.filter(item =>
      (item.title || '').toLowerCase().includes(q) ||
      (item.url  || '').toLowerCase().includes(q)
    );

    archiveList.innerHTML = results.map(item => renderArchiveItem(item)).join('')
      || '<div style="font-size:12px;color:var(--muted);padding:8px 0">No results</div>';
  } catch (err) {
    console.warn('[tab-out] Archive search failed:', err);
  }
});


/* ----------------------------------------------------------------
   CONTEXT MENU
   ---------------------------------------------------------------- */

const ctxMenu = document.getElementById('ctx-menu');

function hideCtxMenu() {
  if (ctxMenu) ctxMenu.style.display = 'none';
}

function showCtxMenu(x, y, items) {
  if (!ctxMenu) return;

  ctxMenu.innerHTML = items.map(item => {
    if (item.sep) return `<div class="ctx-sep"></div>`;
    if (item.label) return `<div class="ctx-label">${item.label}</div>`;
    const dot = item.color ? `<span class="ctx-color-dot" style="background:${item.color}"></span>` : '';
    const dangerClass = item.danger ? ' danger' : '';
    return `<div class="ctx-item${dangerClass}" data-ctx-action="${item.action}" data-ctx-payload="${(item.payload || '').replace(/"/g, '&quot;')}">${dot}${item.text}</div>`;
  }).join('');

  // Position — nudge inside viewport
  ctxMenu.style.display = 'block';
  const vw = window.innerWidth, vh = window.innerHeight;
  const w = ctxMenu.offsetWidth, h = ctxMenu.offsetHeight;
  ctxMenu.style.left = (x + w > vw ? vw - w - 4 : x) + 'px';
  ctxMenu.style.top  = (y + h > vh ? Math.max(4, vh - h - 4) : y) + 'px';
}

// Build group sub-items from chromeTabGroups
function groupMenuItems(payloadFn) {
  const items = [{ label: 'Move to group' }];
  for (const cg of chromeTabGroups) {
    const color = CHROME_GROUP_COLORS[cg.color] || CHROME_GROUP_COLORS.grey;
    items.push({ text: cg.title || 'Unnamed', action: 'ctx-move-to-group', payload: payloadFn(cg.id), color });
  }
  items.push({ text: '+ New group', action: 'ctx-move-to-group', payload: payloadFn('new') });
  return items;
}

// Returns menu items for local saved groups, organized by folder in layout order
function localGroupMenuItems(payloadFn, localGroups, folders = [], foldersOrder = []) {
  if (!localGroups.length) return [];

  const sortedFolders = [...folders];
  if (foldersOrder.length > 0) {
    const pos = new Map(foldersOrder.map((id, i) => [id, i]));
    sortedFolders.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : Infinity) - (pos.has(b.id) ? pos.get(b.id) : Infinity));
  }

  const folderIds = new Set(sortedFolders.map(f => f.id));
  const ungrouped = localGroups.filter(g => !g.folderId || !folderIds.has(g.folderId));
  const byFolder  = new Map(sortedFolders.map(f => [f.id, []]));
  localGroups.filter(g => g.folderId && byFolder.has(g.folderId)).forEach(g => byFolder.get(g.folderId).push(g));

  const items = [{ sep: true }, { label: 'Saved groups' }];

  for (const g of ungrouped) {
    const color = CHROME_GROUP_COLORS[g.color] || CHROME_GROUP_COLORS.grey;
    items.push({ text: g.name, action: 'ctx-move-to-local-group', payload: payloadFn(g.id), color });
  }

  for (const folder of sortedFolders) {
    const folderGroups = byFolder.get(folder.id) || [];
    if (!folderGroups.length) continue;
    items.push({ label: folder.name });
    for (const g of folderGroups) {
      const color = CHROME_GROUP_COLORS[g.color] || CHROME_GROUP_COLORS.grey;
      items.push({ text: g.name, action: 'ctx-move-to-local-group', payload: payloadFn(g.id), color });
    }
  }

  return items;
}

document.addEventListener('contextmenu', async (e) => {
  const chip = e.target.closest('.page-chip[data-tab-id]');
  const savedChip = !chip && e.target.closest('.page-chip[data-action="restore-single-tab"]');
  const savedGroupCard = !chip && !savedChip && e.target.closest('.saved-group-card');
  const folderHeader = !chip && !savedChip && !savedGroupCard && e.target.closest('.folder-header');
  const card = !chip && !savedChip && !savedGroupCard && !folderHeader && e.target.closest('.mission-card.domain-card');
  if (!chip && !savedChip && !savedGroupCard && !folderHeader && !card) return;

  e.preventDefault();

  const { localGroups = [], folders = [], foldersOrder = [] } = await chrome.storage.local.get(['localGroups', 'folders', 'foldersOrder']);
  const activeLocalGroups = localGroups.filter(g => g.tabs && g.tabs.length > 0);

  // Sort folders in layout order for use throughout this handler
  const sortedFolders = [...folders];
  if (foldersOrder.length > 0) {
    const pos = new Map(foldersOrder.map((id, i) => [id, i]));
    sortedFolders.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : Infinity) - (pos.has(b.id) ? pos.get(b.id) : Infinity));
  }

  if (savedChip) {
    const tabUrl      = savedChip.dataset.tabUrl || '';
    const fromGroupId = savedChip.dataset.groupId;
    const tabTitle    = savedChip.querySelector('.chip-text')?.textContent || tabUrl;
    const otherGroups = activeLocalGroups.filter(g => g.id !== fromGroupId);

    showCtxMenu(e.clientX, e.clientY, [
      ...localGroupMenuItems(gid => JSON.stringify({ url: tabUrl, title: tabTitle, localGroupId: gid, fromGroupId }), otherGroups, sortedFolders, foldersOrder),
      { sep: true },
      { text: 'Remove from group', action: 'ctx-remove-from-local-group', payload: JSON.stringify({ url: tabUrl, groupId: fromGroupId }), danger: true },
    ]);
    return;
  }

  if (savedGroupCard) {
    const groupId = savedGroupCard.dataset.localGroupId;
    const group = localGroups.find(g => g.id === groupId);
    const items = [{ label: 'Move to folder' }];
    for (const f of sortedFolders) {
      items.push({ text: f.name, action: 'ctx-assign-to-folder', payload: JSON.stringify({ groupId, folderId: f.id }) });
    }
    items.push({ text: '+ New folder', action: 'ctx-new-folder-assign', payload: JSON.stringify({ groupId }) });
    if (group?.folderId) {
      items.push({ sep: true });
      items.push({ text: 'Remove from folder', action: 'ctx-assign-to-folder', payload: JSON.stringify({ groupId, folderId: null }), danger: true });
    }
    showCtxMenu(e.clientX, e.clientY, items);
    return;
  }

  if (folderHeader) {
    const folderId = folderHeader.dataset.folderId;
    showCtxMenu(e.clientX, e.clientY, [
      { text: 'Delete folder', action: 'ctx-delete-folder', payload: JSON.stringify({ folderId }), danger: true },
    ]);
    return;
  }

  if (chip) {
    const tabId   = chip.dataset.tabId;
    const tabUrl  = chip.dataset.tabUrl || '';
    const tabTitle = chip.querySelector('.chip-text')?.textContent || tabUrl;

    showCtxMenu(e.clientX, e.clientY, [
      ...groupMenuItems(gid => JSON.stringify({ tabId, gid: String(gid) })),
      ...localGroupMenuItems(gid => JSON.stringify({ url: tabUrl, title: tabTitle, localGroupId: gid }), activeLocalGroups, sortedFolders, foldersOrder),
      { sep: true },
      { text: 'Save for later', action: 'ctx-save-later', payload: JSON.stringify({ url: tabUrl, title: tabTitle }) },
      { text: 'Close tab',      action: 'ctx-close-tab',  payload: JSON.stringify({ url: tabUrl }), danger: true },
    ]);
  } else if (card) {
    const domainId   = card.dataset.domainId;
    const domainTabs = openTabs.filter(t => {
      const stableId = 'domain-' + ((() => { try { return new URL(t.url).hostname; } catch { return ''; } })()).replace(/[^a-z0-9]/g, '-');
      return stableId === domainId && t.id;
    });
    const tabIds = [...new Set(domainTabs.map(t => t.id))];

    const tabPairs = domainTabs
      .filter((t, i, arr) => arr.findIndex(x => x.url === t.url) === i)
      .map(t => ({ url: t.url, title: t.title || t.url }));

    showCtxMenu(e.clientX, e.clientY, [
      ...groupMenuItems(gid => JSON.stringify({ tabIds: JSON.stringify(tabIds), gid: String(gid) })),
      ...localGroupMenuItems(gid => JSON.stringify({ tabPairs: JSON.stringify(tabPairs), localGroupId: gid }), activeLocalGroups, sortedFolders, foldersOrder),
      { sep: true },
      { text: `Close all (${tabIds.length})`, action: 'ctx-close-domain', payload: JSON.stringify({ tabIds: JSON.stringify(tabIds) }), danger: true },
    ]);
  }
});

document.addEventListener('click', async (e) => {
  if (!ctxMenu || ctxMenu.style.display === 'none') return;

  const item = e.target.closest('[data-ctx-action]');
  if (!item) { hideCtxMenu(); return; }

  const action  = item.dataset.ctxAction;
  const payload = JSON.parse(item.dataset.ctxPayload || '{}');
  hideCtxMenu();

  if (action === 'ctx-move-to-group') {
    const tabIds = payload.tabIds ? JSON.parse(payload.tabIds) : [Number(payload.tabId)];
    const numIds = tabIds.map(Number).filter(Boolean);
    if (!numIds.length) return;

    if (payload.gid === 'new') {
      const name = window.prompt('New group name:');
      if (name === null) return;
      const groupId = await chrome.tabs.group({ tabIds: numIds });
      await chrome.tabGroups.update(groupId, { title: name });
    } else {
      await chrome.tabs.group({ tabIds: numIds, groupId: Number(payload.gid) });
    }
    await renderDashboard();
  }

  if (action === 'ctx-save-later') {
    const { url, title } = payload;
    if (!url) return;
    await saveTabForLater({ url, title });
    const tab = openTabs.find(t => t.url === url);
    if (tab?.id) await chrome.tabs.remove(tab.id);
  }

  if (action === 'ctx-close-tab') {
    const tab = openTabs.find(t => t.url === payload.url);
    if (tab?.id) await chrome.tabs.remove(tab.id);
  }

  if (action === 'ctx-close-domain') {
    const tabIds = JSON.parse(payload.tabIds || '[]').map(Number).filter(Boolean);
    if (tabIds.length) await chrome.tabs.remove(tabIds);
  }

  if (action === 'ctx-move-to-local-group') {
    const { localGroupId, fromGroupId, url, title, tabPairs } = payload;
    if (!localGroupId) return;

    const { localGroups = [] } = await chrome.storage.local.get('localGroups');
    const group = localGroups.find(g => g.id === localGroupId);
    if (!group) return;

    // Build list of tabs to add (single tab or multiple from a domain card)
    const toAdd = tabPairs
      ? JSON.parse(tabPairs)
      : [{ url, title: title || url }];

    // Add to target group
    const urlSet = new Set(group.tabs.map(t => t.url));
    for (const t of toAdd) {
      if (!urlSet.has(t.url)) {
        group.tabs.push({ url: t.url, title: t.title || t.url, addedAt: new Date().toISOString() });
        urlSet.add(t.url);
      }
    }
    group.updatedAt = new Date().toISOString();

    // Remove from source local group (when moving between saved groups)
    if (fromGroupId) {
      const src = localGroups.find(g => g.id === fromGroupId);
      if (src) {
        const urlsToMove = new Set(toAdd.map(t => t.url));
        src.tabs = src.tabs.filter(t => !urlsToMove.has(t.url));
        src.updatedAt = new Date().toISOString();
      }
    }

    await chrome.storage.local.set({ localGroups });

    // Close open tabs (only when moving from open tabs, not between saved groups)
    if (!fromGroupId) {
      const urlsToClose = new Set(toAdd.map(t => t.url));
      const tabsToClose = openTabs.filter(t => urlsToClose.has(t.url) && t.id);
      if (tabsToClose.length) await chrome.tabs.remove(tabsToClose.map(t => t.id));
    }

    showToast(`Moved to "${group.name}"`);
    await renderDashboard();
  }

  if (action === 'ctx-remove-from-local-group') {
    const { url, groupId } = payload;
    if (!url || !groupId) return;
    const { localGroups = [] } = await chrome.storage.local.get('localGroups');
    const group = localGroups.find(g => g.id === groupId);
    if (!group) return;
    group.tabs = group.tabs.filter(t => t.url !== url);
    group.updatedAt = new Date().toISOString();
    await chrome.storage.local.set({ localGroups });
    await renderDashboard();
  }

  if (action === 'ctx-assign-to-folder') {
    const { groupId, folderId } = payload;
    const { localGroups = [] } = await chrome.storage.local.get('localGroups');
    const group = localGroups.find(g => g.id === groupId);
    if (!group) return;
    if (folderId === null) delete group.folderId;
    else group.folderId = folderId;
    await chrome.storage.local.set({ localGroups });
    return;
  }

  if (action === 'ctx-delete-folder') {
    const { folderId } = payload;
    const { folders = [], localGroups = [] } = await chrome.storage.local.get(['folders', 'localGroups']);
    const folderObj = folders.find(f => f.id === folderId);
    if (!folderObj) return;
    if (!confirm(`Delete folder "${folderObj.name}"? Groups will become ungrouped.`)) return;
    for (const g of localGroups) { if (g.folderId === folderId) delete g.folderId; }
    await chrome.storage.local.set({ folders: folders.filter(f => f.id !== folderId), localGroups });
    return;
  }

  if (action === 'ctx-new-folder-assign') {
    const { groupId } = payload;
    const name = window.prompt('New folder name:');
    if (!name?.trim()) return;
    const { folders = [], localGroups = [] } = await chrome.storage.local.get(['folders', 'localGroups']);
    const newFolder = { id: Date.now().toString() + Math.random().toString(36).slice(2), name: name.trim(), collapsed: false };
    folders.push(newFolder);
    const group = localGroups.find(g => g.id === groupId);
    if (group) group.folderId = newFolder.id;
    await chrome.storage.local.set({ folders, localGroups });
    return;
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideCtxMenu();
});


/* ----------------------------------------------------------------
   INITIALIZE
   ---------------------------------------------------------------- */
let renderTimer = null;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => renderDashboard(), 150);
}

// Re-renders only the open tabs section (not saved groups).
// Used by tab events so that Gmail navigations and unrelated tab activity
// never touch the saved groups DOM.
let openTabsTimer = null;
function scheduleOpenTabsRender() {
  clearTimeout(openTabsTimer);
  openTabsTimer = setTimeout(() => renderStaticDashboard({ savedGroups: false }), 150);
}

// Re-renders only the saved groups section.
// Used by storage.onChanged so only data-driven changes update saved groups.
let savedGroupsTimer = null;
function scheduleSavedGroupsRender() {
  clearTimeout(savedGroupsTimer);
  savedGroupsTimer = setTimeout(() => renderSavedGroupsSection(), 150);
}

renderDashboard();

const pendingNewTabs = new Set();

chrome.tabs.onRemoved.addListener((tabId) => { pendingNewTabs.delete(tabId); scheduleOpenTabsRender(); });
chrome.tabs.onCreated.addListener((tab) => { pendingNewTabs.add(tab.id); scheduleOpenTabsRender(); });
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (pendingNewTabs.has(tabId) && changeInfo.status === 'complete') {
    const url = tab.url || '';
    const isReal = url && !url.startsWith('chrome://') && !url.startsWith('chrome-extension://') && !url.startsWith('about:');
    if (isReal) pendingNewTabs.delete(tabId);
    scheduleOpenTabsRender();
  }
});
// Only re-render saved groups for structural changes — tab count, folder assignment,
// or group count. Skips title/URL/description updates and reorder-only changes
// (localGroupsOrder, foldersOrder) to avoid flicker on every background sync.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if ('folders' in changes) { scheduleSavedGroupsRender(); return; }
  if ('localGroups' in changes) {
    const prev = changes.localGroups.oldValue || [];
    const next = changes.localGroups.newValue || [];
    if (prev.length !== next.length) { scheduleSavedGroupsRender(); return; }
    const structureChanged = next.some(g => {
      const p = prev.find(p => p.id === g.id);
      return !p ||
        (p.tabs?.length ?? 0) !== (g.tabs?.length ?? 0) ||
        p.folderId !== g.folderId;
    });
    if (structureChanged) scheduleSavedGroupsRender();
  }
});
