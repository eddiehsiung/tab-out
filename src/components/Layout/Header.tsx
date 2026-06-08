function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function getDateDisplay() {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });
}

export function Header() {
  return (
    <header>
      <div className="header-left">
        <h1 id="greeting">{getGreeting()}</h1>
        <div className="date" id="dateDisplay">{getDateDisplay()}</div>
      </div>
    </header>
  );
}
