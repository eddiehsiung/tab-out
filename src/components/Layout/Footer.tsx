interface Props {
  tabCount: number;
}

export function Footer({ tabCount }: Props) {
  return (
    <footer>
      <div className="footer-stats">
        <div className="stat">
          <div className="stat-num" id="statTabs">{tabCount || '—'}</div>
          <div className="stat-label">Open tabs</div>
        </div>
      </div>
      <div className="last-refresh">
        <span style={{ color: 'var(--muted)', fontSize: 11 }}>
          <a href="https://github.com/zarazhangrui/tab-out" target="_top"
            style={{ color: 'var(--muted)', textDecoration: 'underline', textUnderlineOffset: 2 }}>
            Tab Out
          </a>
          {' by '}
          <a href="https://x.com/zarazhangrui" target="_top"
            style={{ color: 'var(--muted)', textDecoration: 'underline', textUnderlineOffset: 2 }}>
            Zara
          </a>
          {' · Eddie'}
        </span>
      </div>
    </footer>
  );
}
