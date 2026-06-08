interface Props {
  query: string;
  onChange: (q: string) => void;
}

export function SearchBar({ query, onChange }: Props) {
  return (
    <div className="global-search-bar">
      <input
        type="text"
        className="groups-search"
        placeholder="Search tabs and groups…"
        value={query}
        onChange={e => onChange(e.target.value)}
      />
    </div>
  );
}
