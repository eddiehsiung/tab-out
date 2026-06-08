export const CHROME_GROUP_COLORS: Record<string, string> = {
  grey:   '#9e9e9e',
  blue:   '#1a73e8',
  red:    '#d93025',
  yellow: '#f9ab00',
  green:  '#1e8e3e',
  pink:   '#d01884',
  purple: '#8430ce',
  cyan:   '#007b83',
};

export const IS_PANEL = new URLSearchParams(window.location.search).has('panel');

export function groupColor(color?: string): string {
  return CHROME_GROUP_COLORS[color ?? ''] ?? CHROME_GROUP_COLORS.grey;
}

export function formatMonthYear(dateStr?: string): string {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const now   = new Date();
  const startOfToday     = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfYesterday = new Date(+startOfToday - 864e5);
  const startOfWeek      = new Date(+startOfToday - now.getDay() * 864e5);
  const startOfMonth     = new Date(now.getFullYear(), now.getMonth(), 1);
  if (date >= startOfToday)     return 'Today';
  if (date >= startOfYesterday) return 'Yesterday';
  if (date >= startOfWeek)      return 'This week';
  if (date >= startOfMonth)     return 'This month';
  return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function timeAgo(dateStr?: string): string {
  if (!dateStr) return '';
  const diffMins  = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays  = Math.floor(diffHours / 24);
  if (diffMins < 1)   return 'just now';
  if (diffMins < 60)  return `${diffMins} min ago`;
  if (diffHours < 24) return `${diffHours} hr${diffHours !== 1 ? 's' : ''} ago`;
  if (diffDays === 1) return 'yesterday';
  return `${diffDays} days ago`;
}

export function friendlyDomain(hostname: string): string {
  return hostname.replace(/^www\./, '').split('.')[0];
}

export function stripTitleNoise(title: string): string {
  return title
    .replace(/^\(\d+\+?\)\s*/, '')
    .replace(/\s*\([\d,]+\+?\)\s*/g, ' ')
    .replace(/\s*[\-‐-―]\s*[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '')
    .replace(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '')
    .replace(/\s+on X:\s*/, ': ')
    .replace(/\s*\/\s*X\s*$/, '')
    .trim();
}

export function cleanTitle(title: string, hostname: string): string {
  if (!title || !hostname) return title || '';
  const friendly  = friendlyDomain(hostname);
  const domain    = hostname.replace(/^www\./, '');
  const seps      = [' - ', ' | ', ' — ', ' · ', ' – '];
  for (const sep of seps) {
    const idx = title.lastIndexOf(sep);
    if (idx === -1) continue;
    const suffix    = title.slice(idx + sep.length).trim();
    const suffixLow = suffix.toLowerCase();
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

export function smartTitle(title: string, url: string): string {
  if (!url) return title || '';
  let pathname = '', hostname = '';
  try { const u = new URL(url); pathname = u.pathname; hostname = u.hostname; }
  catch { return title || ''; }
  const titleIsUrl = !title || title === url || title.startsWith(hostname) || title.startsWith('http');
  if ((hostname === 'x.com' || hostname === 'twitter.com') && pathname.includes('/status/')) {
    const username = pathname.split('/')[1];
    if (username) return titleIsUrl ? `Post by @${username}` : title;
  }
  if (hostname === 'github.com') {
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
  if ((hostname === 'www.reddit.com' || hostname === 'reddit.com') && pathname.includes('/comments/')) {
    const parts  = pathname.split('/').filter(Boolean);
    const subIdx = parts.indexOf('r');
    if (subIdx !== -1 && parts[subIdx + 1]) {
      if (titleIsUrl) return `r/${parts[subIdx + 1]} post`;
    }
  }
  return title || url;
}

export function tabLabel(title: string, url: string): string {
  return cleanTitle(smartTitle(stripTitleNoise(title || ''), url), '');
}

export function faviconUrl(url: string): string {
  try {
    const domain = new URL(url).hostname;
    return domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=16` : '';
  } catch { return ''; }
}
