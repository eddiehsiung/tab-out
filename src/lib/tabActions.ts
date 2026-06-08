// Chrome tab actions — ported from app.js

export async function focusTab(url: string) {
  if (!url) return;
  const allTabs = await chrome.tabs.query({});
  const currentWindow = await chrome.windows.getCurrent();
  let matches = allTabs.filter(t => t.url === url);
  if (matches.length === 0) {
    try {
      const hostname = new URL(url).hostname;
      matches = allTabs.filter(t => { try { return new URL(t.url || '').hostname === hostname; } catch { return false; } });
    } catch { return; }
  }
  if (matches.length === 0) return;
  const target = matches.find(t => t.windowId === currentWindow.id) ?? matches[0];
  await chrome.tabs.update(target.id!, { active: true });
  await chrome.windows.update(target.windowId, { focused: true });
}

export async function closeTabsByUrls(urls: string[]) {
  if (!urls.length) return;
  const targetHostnames: string[] = [];
  const exactUrls = new Set<string>();
  for (const u of urls) {
    if (u.startsWith('file://')) { exactUrls.add(u); }
    else { try { targetHostnames.push(new URL(u).hostname); } catch { /* skip */ } }
  }
  const allTabs = await chrome.tabs.query({});
  const toClose = allTabs.filter(t => {
    const tabUrl = t.url || '';
    if (tabUrl.startsWith('file://') && exactUrls.has(tabUrl)) return true;
    try { const h = new URL(tabUrl).hostname; return h && targetHostnames.includes(h); }
    catch { return false; }
  }).map(t => t.id!);
  if (toClose.length) await chrome.tabs.remove(toClose);
}

export async function closeTabsExact(urls: string[]) {
  if (!urls.length) return;
  const urlSet = new Set(urls);
  const allTabs = await chrome.tabs.query({});
  const toClose = allTabs.filter(t => urlSet.has(t.url || '')).map(t => t.id!);
  if (toClose.length) await chrome.tabs.remove(toClose);
}

export async function saveTabForLater(tab: { url: string; title: string }) {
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

export function playCloseSound() {
  try {
    const ctx = new AudioContext();
    const t = ctx.currentTime;
    const duration = 0.25;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const pos = i / data.length;
      const env = pos < 0.1 ? pos / 0.1 : Math.pow(1 - (pos - 0.1) / 0.9, 1.5);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.0;
    filter.frequency.setValueAtTime(4000, t);
    filter.frequency.exponentialRampToValueAtTime(400, t + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    source.connect(filter).connect(gain).connect(ctx.destination);
    source.start(t);
    setTimeout(() => ctx.close(), 500);
  } catch { /* fail silently */ }
}

export function shootConfetti(x: number, y: number) {
  const colors = ['#c8713a','#e8a070','#5a7a62','#8aaa92','#5a6b7a','#8a9baa','#d4b896','#b35a5a'];
  for (let i = 0; i < 17; i++) {
    const el = document.createElement('div');
    const isCircle = Math.random() > 0.5;
    const size = 5 + Math.random() * 6;
    const color = colors[Math.floor(Math.random() * colors.length)];
    el.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${size}px;height:${size}px;background:${color};border-radius:${isCircle ? '50%' : '2px'};pointer-events:none;z-index:9999;transform:translate(-50%,-50%);opacity:1;`;
    document.body.appendChild(el);
    const angle = Math.random() * Math.PI * 2;
    const speed = 60 + Math.random() * 120;
    const vx = Math.cos(angle) * speed;
    const vy = Math.sin(angle) * speed - 80;
    const gravity = 200;
    const startTime = performance.now();
    const dur = 700 + Math.random() * 200;
    function frame(now: number) {
      const elapsed = (now - startTime) / 1000;
      const progress = elapsed / (dur / 1000);
      if (progress >= 1) { el.remove(); return; }
      const px = vx * elapsed;
      const py = vy * elapsed + 0.5 * gravity * elapsed * elapsed;
      const opacity = progress < 0.5 ? 1 : 1 - (progress - 0.5) * 2;
      const rotate = elapsed * 200 * (isCircle ? 0 : 1);
      el.style.transform = `translate(calc(-50% + ${px}px), calc(-50% + ${py}px)) rotate(${rotate}deg)`;
      el.style.opacity = String(opacity);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
}
