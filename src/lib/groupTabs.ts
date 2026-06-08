import type { OpenTab } from '../hooks/useOpenTabs';
import { friendlyDomain } from './utils';

// Declared by config.local.js if present
declare const LOCAL_LANDING_PAGE_PATTERNS: LandingPagePattern[] | undefined;
declare const LOCAL_CUSTOM_GROUPS: CustomGroupRule[] | undefined;

interface LandingPagePattern {
  hostname?: string;
  hostnameEndsWith?: string;
  pathExact?: string[];
  pathPrefix?: string;
  test?: (pathname: string, url: string) => boolean;
}

interface CustomGroupRule {
  hostname?: string;
  hostnameEndsWith?: string;
  pathPrefix?: string;
  groupKey: string;
  groupLabel: string;
}

export interface DomainGroup {
  domain: string;
  label?: string;
  tabs: OpenTab[];
}

export interface TabGroupCard {
  id: number | 'ungrouped';
  name: string;
  color: string;
  tabs: OpenTab[];
}

const LANDING_PAGE_PATTERNS: LandingPagePattern[] = [
  { hostname: 'mail.google.com', test: (_, h) => !h.includes('#inbox/') && !h.includes('#sent/') && !h.includes('#search/') },
  { hostname: 'x.com',            pathExact: ['/home'] },
  { hostname: 'www.linkedin.com', pathExact: ['/'] },
  { hostname: 'github.com',       pathExact: ['/'] },
  { hostname: 'www.youtube.com',  pathExact: ['/'] },
  ...(typeof LOCAL_LANDING_PAGE_PATTERNS !== 'undefined' ? LOCAL_LANDING_PAGE_PATTERNS : []),
];

const CUSTOM_GROUPS: CustomGroupRule[] =
  typeof LOCAL_CUSTOM_GROUPS !== 'undefined' ? LOCAL_CUSTOM_GROUPS : [];

function isLandingPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return LANDING_PAGE_PATTERNS.some(p => {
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

function matchCustomGroup(url: string): CustomGroupRule | null {
  try {
    const parsed = new URL(url);
    return CUSTOM_GROUPS.find(r => {
      const hostMatch = r.hostname
        ? parsed.hostname === r.hostname
        : r.hostnameEndsWith
          ? parsed.hostname.endsWith(r.hostnameEndsWith)
          : false;
      if (!hostMatch) return false;
      if (r.pathPrefix) return parsed.pathname.startsWith(r.pathPrefix);
      return true;
    }) ?? null;
  } catch { return null; }
}

export function groupByDomain(tabs: OpenTab[]): DomainGroup[] {
  const groupMap: Record<string, DomainGroup> = {};
  const landingTabs: OpenTab[] = [];

  for (const tab of tabs) {
    try {
      if (!tab.url) continue;
      if (isLandingPage(tab.url)) { landingTabs.push(tab); continue; }
      const custom = matchCustomGroup(tab.url);
      if (custom) {
        if (!groupMap[custom.groupKey]) groupMap[custom.groupKey] = { domain: custom.groupKey, label: custom.groupLabel, tabs: [] };
        groupMap[custom.groupKey].tabs.push(tab);
        continue;
      }
      let hostname = tab.url.startsWith('file://') ? 'local-files' : new URL(tab.url).hostname;
      if (!hostname) continue;
      if (!groupMap[hostname]) groupMap[hostname] = { domain: hostname, tabs: [] };
      groupMap[hostname].tabs.push(tab);
    } catch { /* skip malformed URLs */ }
  }

  if (landingTabs.length > 0) groupMap['__landing-pages__'] = { domain: '__landing-pages__', tabs: landingTabs };

  const landingHostnames = new Set(LANDING_PAGE_PATTERNS.map(p => p.hostname).filter(Boolean));
  const landingSuffixes  = LANDING_PAGE_PATTERNS.map(p => p.hostnameEndsWith).filter(Boolean) as string[];
  function isLandingDomain(d: string) {
    return landingHostnames.has(d) || landingSuffixes.some(s => d.endsWith(s));
  }

  return Object.values(groupMap).sort((a, b) => {
    const aL = a.domain === '__landing-pages__';
    const bL = b.domain === '__landing-pages__';
    if (aL !== bL) return aL ? -1 : 1;
    const aP = isLandingDomain(a.domain);
    const bP = isLandingDomain(b.domain);
    if (aP !== bP) return aP ? -1 : 1;
    return b.tabs.length - a.tabs.length;
  });
}

export function groupByTabGroup(
  tabs: OpenTab[],
  chromeTabGroups: chrome.tabGroups.TabGroup[]
): TabGroupCard[] {
  const groupMap: Record<number, TabGroupCard> = {};
  for (const cg of chromeTabGroups) {
    groupMap[cg.id] = { id: cg.id, name: cg.title ?? '', color: cg.color, tabs: [] };
  }
  const ungrouped: OpenTab[] = [];
  for (const tab of tabs) {
    if (tab.groupId !== -1 && groupMap[tab.groupId]) groupMap[tab.groupId].tabs.push(tab);
    else ungrouped.push(tab);
  }
  const cards = Object.values(groupMap).filter(g => g.tabs.length > 0).sort((a, b) => b.tabs.length - a.tabs.length);
  if (ungrouped.length > 0) cards.push({ id: 'ungrouped', name: 'Ungrouped', color: 'grey', tabs: ungrouped });
  return cards;
}

export { friendlyDomain };
