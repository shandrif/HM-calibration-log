/** Small line illustration for empty lists: a stack of timer cards. Drawn for this app, colours come from the theme. */
export function EmptyArt() {
  return (
    <svg className="empty-art" viewBox="0 0 200 140" width="180" height="126" aria-hidden>
      <ellipse className="ea-shadow" cx="100" cy="126" rx="62" ry="7" />
      <rect className="ea-card ea-back2" x="52" y="22" width="96" height="64" rx="14" />
      <rect className="ea-card ea-back1" x="44" y="34" width="112" height="70" rx="14" />
      <rect className="ea-card ea-front" x="36" y="46" width="128" height="76" rx="16" />
      <circle className="ea-ring-track" cx="72" cy="84" r="17" />
      <path className="ea-ring" d="M72 67 A17 17 0 0 1 89 84" />
      <rect className="ea-line" x="100" y="72" width="46" height="8" rx="4" />
      <rect className="ea-line ea-short" x="100" y="88" width="30" height="8" rx="4" />
    </svg>
  );
}
