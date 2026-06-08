import { useState } from 'react';
import type { DeferredItem } from '../../lib/storage';
import { timeAgo, faviconUrl } from '../../lib/utils';

interface Props {
  active:   DeferredItem[];
  archived: DeferredItem[];
}

export function DeferredColumn({ active, archived }: Props) {
  const [archiveOpen, setArchiveOpen]   = useState(false);
  const [archiveSearch, setArchiveSearch] = useState('');

  if (active.length === 0 && archived.length === 0) return null;

  const filteredArchive = archiveSearch.trim()
    ? archived.filter(i =>
        (i.title ?? '').toLowerCase().includes(archiveSearch.toLowerCase()) ||
        (i.url ?? '').toLowerCase().includes(archiveSearch.toLowerCase())
      )
    : archived;

  return (
    <div className="deferred-column" id="deferredColumn">
      <div className="section-header">
        <h2>Saved for later</h2>
        <div className="section-line" />
        <div className="section-count" id="deferredCount">
          {active.length > 0 ? `${active.length} item${active.length !== 1 ? 's' : ''}` : ''}
        </div>
      </div>

      {active.length > 0
        ? <div className="deferred-list" id="deferredList">
            {active.map(item => <DeferredItem key={item.id} item={item} />)}
          </div>
        : <div className="deferred-empty" id="deferredEmpty">
            Nothing saved. Living in the moment.
          </div>
      }

      {archived.length > 0 && (
        <div className="deferred-archive" id="deferredArchive">
          <button className="archive-toggle" id="archiveToggle"
            onClick={() => setArchiveOpen(o => !o)}>
            <svg className={`archive-chevron${archiveOpen ? ' open' : ''}`}
              xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"
              strokeWidth="2" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
            </svg>
            Archive
            <span className="archive-count" id="archiveCount">({archived.length})</span>
          </button>
          {archiveOpen && (
            <div className="archive-body" id="archiveBody">
              <input
                type="text"
                className="archive-search"
                placeholder="Search archived tabs..."
                value={archiveSearch}
                onChange={e => setArchiveSearch(e.target.value)}
              />
              <div className="archive-list" id="archiveList">
                {filteredArchive.map(item => <ArchiveItem key={item.id} item={item} />)}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DeferredItem({ item }: { item: DeferredItem }) {
  let domain = '';
  try { domain = new URL(item.url).hostname.replace(/^www\./, ''); } catch {}
  const favicon = faviconUrl(item.url);
  const ago     = timeAgo(item.savedAt);

  return (
    <div className="deferred-item" data-deferred-id={item.id}>
      <input
        type="checkbox"
        className="deferred-checkbox"
        onChange={() => checkDeferred(item.id)}
      />
      <div className="deferred-info">
        <a href={item.url} target="_blank" rel="noopener" className="deferred-title" title={item.title}>
          {favicon && <img src={favicon} alt="" style={{width:14,height:14,verticalAlign:-2,marginRight:4}}
            onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />}
          {item.title || item.url}
        </a>
        <div className="deferred-meta">
          <span>{domain}</span>
          <span>{ago}</span>
        </div>
      </div>
      <button className="deferred-dismiss" title="Dismiss"
        onClick={() => dismissDeferred(item.id)}>
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"
          strokeWidth="2" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}

function ArchiveItem({ item }: { item: DeferredItem }) {
  const ago = item.completedAt ? timeAgo(item.completedAt) : timeAgo(item.savedAt);
  return (
    <div className="archive-item">
      <a href={item.url} target="_blank" rel="noopener" className="archive-item-title" title={item.title}>
        {item.title || item.url}
      </a>
      <span className="archive-item-date">{ago}</span>
    </div>
  );
}

async function checkDeferred(id: string) {
  const { deferred = [] } = await chrome.storage.local.get('deferred');
  const item = deferred.find((t: DeferredItem) => t.id === id);
  if (!item) return;
  item.completed = true;
  item.completedAt = new Date().toISOString();
  await chrome.storage.local.set({ deferred });
}

async function dismissDeferred(id: string) {
  const { deferred = [] } = await chrome.storage.local.get('deferred');
  const item = deferred.find((t: DeferredItem) => t.id === id);
  if (!item) return;
  item.dismissed = true;
  await chrome.storage.local.set({ deferred });
}
