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
