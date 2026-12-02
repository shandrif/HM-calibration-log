/** Width of the timer in em, as cards (tablets) and as plain digits (phones). CSS divides the free width by it so the timer fills the tile. */
export function flipWidths(value: string): { cards: number; plain: number } {
  let cards = 0;
  let plain = 0;
  for (const ch of value) {
    if (/\d/.test(ch)) {
      cards += 0.73;
      plain += 0.6;
    } else if (ch === ':') {
      cards += 0.37;
      plain += 0.3;
    } else {
      cards += 0.67;
      plain += 0.62;
    }
  }
  return { cards: +cards.toFixed(2), plain: +plain.toFixed(2) };
}

/**
 * Timer digits as split-flap cards (cards show on tablets, plain digits on phones where there is no room).
 * A digit that changes is re-mounted, which plays the short flip animation. Transform only, so it stays cheap.
 */
export function FlipClock({ value }: { value: string }) {
  return (
    <span className="flip" role="text" aria-label={value}>
      {[...value].map((ch, i) =>
        /\d/.test(ch) ? (
          <span key={`${i}-${ch}`} className="flip-d" aria-hidden>
            {ch}
          </span>
        ) : (
          <span key={i} className={ch === ':' ? 'flip-s' : 'flip-s flip-sign'} aria-hidden>
            {ch}
          </span>
        ),
      )}
    </span>
  );
}
