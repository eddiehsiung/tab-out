# Tab Out

**Keep tabs on your tabs.**

Tab Out is a Chrome extension that replaces your new tab page with a dashboard of everything you have open. Tabs are grouped by domain, with homepages (Gmail, X, LinkedIn, etc.) pulled into their own group. Close tabs with a satisfying swoosh + confetti.

No server. No account. No external API calls. Just a Chrome extension.

---

## Install with a coding agent

Send your coding agent (Claude Code, Codex, etc.) this repo and say **"install this"**:

```
https://github.com/eddiehsiung/tab-out
```

The agent will walk you through it. Takes about 1 minute.

---

## Features

- **See all your tabs at a glance** on a clean grid, grouped by domain
- **Homepages group** pulls Gmail inbox, X home, YouTube, LinkedIn, GitHub homepages into one card
- **Close tabs with style** with swoosh sound + confetti burst
- **Duplicate detection** flags when you have the same page open twice, with one-click cleanup
- **Click any tab to jump to it** across windows, no new tab opened
- **Save for later** bookmark tabs to a checklist before closing them
- **Saved groups** auto-synced from Chrome's native tab groups — persist as snapshots after the group closes
- **Folders** organize saved groups into collapsible, drag-to-reorder folders
- **Localhost grouping** shows port numbers next to each tab so you can tell your vibe coding projects apart
- **Expandable groups** show the first 8 tabs with a clickable "+N more"
- **100% local** your data never leaves your machine
- **Pure Chrome extension** no server, no Node.js, no npm, no setup beyond loading the extension

---

## Manual Setup

**1. Clone the repo**

```bash
git clone https://github.com/eddiehsiung/tab-out.git
cd tab-out
```

**2. Build**

```bash
npm install
npm run build
```

**3. Load the Chrome extension**

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked**
4. Select the `dist/` folder inside the repo

**4. Open a new tab**

You'll see Tab Out.

---

## How it works

```
You open a new tab (or the side panel)
  -> Tab Out shows your open tabs grouped by domain or Chrome tab group
  -> Homepages (Gmail, X, etc.) get their own group at the top
  -> Click any tab title to jump to it
  -> Close groups you're done with (swoosh + confetti)
  -> Save tabs for later before closing them
  -> Chrome tab groups are auto-saved as "saved groups" you can restore later
  -> Saved groups can be organized into collapsible folders
```

Everything runs inside the Chrome extension. No external server, no API calls, no data sent anywhere. All data is stored in `chrome.storage.local`.

---

## Saved groups — how tabs are tracked

When you put tabs into a Chrome tab group, Tab Out automatically saves that group. Here's what happens at each stage:

**While the Chrome group is open**
Each tab inside the group is tracked live. If you close a tab, it disappears from the saved group too. The group reflects exactly what's open.

**When the Chrome group is closed** (ungrouped or window closed)
Tab Out freezes the group as a saved snapshot — all the URLs are kept, even though the tabs are gone. The group appears under "Saved groups" without an "Open in Chrome" badge.

**Resuming a saved group**
Click **Resume** to reopen all tabs at once in the Chrome tab group. The tabs will become tracked again.

**Opening a single tab from a saved group**
Click any individual tab title to open just that one tab in the Chrome tab group. This is a 'partial' resume of the saved group. New tabs and tab URL changes are tracked in the saved group. Useful when you're picking up where you left off and want to bring in new tabs alongside the old ones.

**After a browser restart**
Your saved groups are still there. Nothing to do.

**Summary:**

| State | What it means |
|-------|---------------|
| Group shows "Open in Chrome" badge | Tabs are currently open in Chrome |
| Group shows no badge | Saved snapshot — tabs are closed but URLs are kept |
| Tab disappears from a live group | You closed that tab in Chrome |
| Tab survives after group closes | URL was saved when the group dissolved |

---

## Architecture

### Storage schema

```javascript
// Saved tab groups — auto-synced from Chrome's native tab groups
localGroups: [{
  id: string,          // stable local ID
  name: string,        // matches Chrome tab group title
  color: string,       // Chrome group color
  createdAt: string,   // ISO date
  updatedAt: string,
  description?: string,
  folderId?: string,   // assigned folder (undefined = ungrouped)
  tabs: [{
    url: string,
    title: string,
    addedAt: string,
    tabId?: number,    // present when tab is currently open in Chrome; absent for snapshots
  }]
}]

localGroupsOrder: string[]  // ordered list of localGroup IDs (drag-to-reorder)

// Folders for organizing saved groups
folders: [{
  id: string,
  name: string,
  collapsed: boolean,
}]

foldersOrder: string[]  // ordered list of folder IDs (drag-to-reorder)

// "Save for later" checklist
deferred: [{
  id: string,
  url: string,
  title: string,
  savedAt: string,
  completed: boolean,
  dismissed: boolean,
  completedAt?: string,  // present when archived
}]

expandedGroupIds: string[]  // panel mode: saved group cards the user has expanded (persisted)
```

### Tab entry lifecycle

A tab entry in `localGroups[].tabs` has two states:

- **Live entry** (`tabId` present): tab is currently open in Chrome inside the group. Subject to pruning if the tab closes while the group is still open.
- **Snapshot entry** (no `tabId`): persists indefinitely. Used for restoring the group later.

Transitions:
- Tab opens in Chrome group → `syncTabGroups` adds entry with `tabId`
- Tab closes while group is open → prune step removes entry
- Chrome group dissolves → `tabGroups.onRemoved` clears all `tabId` fields → entries become snapshots
- Browser restart → `onStartup` clears all `tabId` fields (Chrome tab IDs are session-scoped)

### Render paths

The dashboard is built in React (Vite + TypeScript). Each section subscribes to its own data source via custom hooks — unrelated events only re-render the relevant subtree:

| Hook | Trigger | What re-renders |
|------|---------|-----------------|
| `useOpenTabs` | `chrome.tabs` events (create, remove, update) | Open tabs section only |
| `useSavedGroups` | `chrome.storage.onChanged` for `localGroups`, `folders` | Saved groups section only |
| `useDeferred` | `chrome.storage.onChanged` for `deferred` | Saved for later column only |

Both hooks debounce at 150ms to coalesce rapid tab events.

### Service worker (`background.js`)

The background service worker can be killed by Chrome at any time. On wake-up, `buildTabCache()` reconstructs the in-memory `tabCache` (maps `tabId → { groupId, url, localGroupId }`). Key events handled:

- `tabs.onCreated/onRemoved/onUpdated` — update badge, drive `syncTabGroups`
- `tabGroups.onRemoved` — clear `tabId` from dissolved group → preserve as snapshot
- `onInstalled/onStartup` — clear all persisted `tabId` fields, rebuild cache

---

## Tech stack

| What | How |
|------|-----|
| Extension | Chrome Manifest V3 |
| UI | React 18 + TypeScript, bundled with Vite |
| Storage | chrome.storage.local |
| Sound | Web Audio API (synthesized, no files) |
| Animations | CSS transitions + JS confetti particles |
| Drag-to-reorder | Native HTML5 drag-and-drop |

---

## License

MIT

---

Built by [Zara](https://x.com/zarazhangrui) and Eddie Hsiung
