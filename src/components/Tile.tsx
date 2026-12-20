import { memo } from 'react';
import { formatDose, formatGrams, UNDO_MS, type Down, recentShots, serviceTenths, SERVICE_PROMPT } from '../../shared/config';
import type { SlotView, TankView } from '../lib/board';
import { useI18n, slotLabel, fmt } from '../lib/i18n';
import { clock, countdown } from '../lib/time';
import { FlipClock, flipWidths } from './FlipClock';
import { Ring } from './Ring';
import { IconDots, IconPower, IconUndo } from './Icons';

interface Props {
  view: SlotView;
  now: number;
  alarming: boolean;
  multiTank?: boolean;
  /** One full timer per tank instead of one big timer and small tank chips (training account first). */
  splitTanks?: boolean;
  off?: Down;
  onPower?: () => void;
  na?: boolean;
  onNA?: () => void;
  onResetTank?: (tk: TankView) => void;
  onShot?: () => void;
  busy: boolean;
  onPrimary: () => void;
  onUndo: () => void;
  onMenu: () => void;
}

/** CSS variables the timer needs to size itself to the free width of the tile. */
function fitVars(value: string) {
  const w = flipWidths(value);
  return { '--fw-c': w.cards, '--fw-p': w.plain } as React.CSSProperties;
}

export const Tile = memo(function Tile({ view, now, alarming, multiTank, splitTanks, off, onPower, onShot, na, onNA, onResetTank, busy, onPrimary, onUndo, onMenu }: Props) {
  const { t } = useI18n();
  const { def, current, phase, latest } = view;
  const { item } = slotLabel(t, def.slot);
  const isEspresso = def.kind === 'espresso';

  // undo always targets the batch logged last (whichever tank it went into)
  const undoLeft = latest ? UNDO_MS - (now - latest.t) : 0;
  const canUndo = !!latest && undoLeft > 0 && now < latest.x;
  const live = (tk: TankView) => !!tk.current && tk.phase !== 'expired' && tk.phase !== 'none';
  const canReset = !canUndo && view.tanks.some(live);

  let big = '—';
  let caption = t.notStarted;
  if (phase === 'brewing') {
    big = countdown(view.remaining);
    caption = t.brewing;
  } else if (phase === 'fresh' || phase === 'soon') {
    big = countdown(view.remaining);
    caption = phase === 'soon' ? t.soon : t.fresh;
  } else if (phase === 'expired') {
    big = '+' + countdown(-view.remaining);
    caption = t.expired;
  }

  // espresso: bad shots thrown during service on the running calibration
  const service = isEspresso && current && phase !== 'none' ? (current.s1 ?? 0) + (current.s2 ?? 0) : 0;
  const recent = isEspresso && current ? recentShots(current, now) : 0;
  const prompt = recent >= SERVICE_PROMPT.shots && phase !== 'none';
  const cta = isEspresso ? (current ? t.recalibrate : t.calibrate) : view.tanks.some((tk) => tk.current) ? t.newBatch : t.start;

  if (na) {
    return (
      <article className="tile" data-phase="na" aria-live="off">
        <header className="tile-head">
          <h3 className="tile-name">{item}</h3>
          <span className="tile-na-chip">{t.na}</span>
        </header>
        <div className="tile-na-body">
          <span className="tile-na-big">{t.na}</span>
          <span className="tile-caption">{t.naTile}</span>
        </div>
        <div className="tile-actions">
          <button className="btn btn-ghost tile-cta" onClick={onNA}>
            {t.naUndo}
          </button>
        </div>
      </article>
    );
  }

  if (off) {
    return (
      <article className="tile" data-phase="off" aria-live="off">
        <header className="tile-head">
          <h3 className="tile-name">{item}</h3>
          <span className="tile-off-chip">
            <IconPower /> {t.offAt}
          </span>
        </header>
        <div className="tile-body">
          <div className="tile-ring tile-ring-off" aria-hidden>
            <IconPower />
          </div>
          <div className="tile-time">
            <div className="tile-big num" style={fitVars(countdown(now - off.off))}>
              <FlipClock value={countdown(now - off.off)} />
            </div>
            <div className="tile-caption">{t.machineOffCaption}</div>
          </div>
        </div>
        <div className="tile-meta">
          <span className="num">
            {t.offSince} {clock(off.off)}
          </span>
          <span className="tile-by">{off.n}</span>
        </div>
        <div className="tile-actions">
          <button className="btn btn-primary tile-cta tile-cta-on" onClick={onPower} disabled={busy} data-busy={busy || undefined}>
            <IconPower /> {t.powerOn}
          </button>
        </div>
      </article>
    );
  }

  const split = !!splitTanks && multiTank && view.tanks.length > 1;
  const tankCaption = (tk: TankView) =>
    tk.phase === 'none' ? t.tankEmpty : tk.phase === 'brewing' ? t.brewing : tk.phase === 'soon' ? t.soon : tk.phase === 'expired' ? t.expired : t.fresh;
  const tankTime = (tk: TankView) => (tk.phase === 'none' ? '—' : tk.phase === 'expired' ? '+' + countdown(-tk.remaining) : countdown(tk.remaining));
  const tankProgress = (tk: TankView) => (tk.phase === 'none' ? 0 : tk.phase === 'expired' ? 1 : tk.phase === 'brewing' ? tk.progress : 1 - tk.progress);

  return (
    <article className="tile" data-phase={split ? 'split' : phase} data-split={split || undefined} data-alarm={alarming || undefined} data-prompt={prompt || undefined} aria-live="off">
      {/* re-mounts on every state change so the light sweeps across the glass once */}
      {phase !== 'none' && <span className="tile-shine" key={phase + (current?.id ?? '')} aria-hidden />}
      <header className="tile-head">
        <h3 className="tile-name">{item}</h3>
        {onNA && (
          <button className="tile-chip-btn tile-na-btn" onClick={onNA} title={t.naTitle.replace('{item}', item)}>
            {t.na}
          </button>
        )}
        {onPower && (
          <button className="tile-chip-btn tile-power" onClick={onPower} aria-label={`${t.cleaning} · ${t.powerOff}`} title={`${t.cleaning} · ${t.powerOff}`}>
            <IconPower /> <span>{t.cleaning}</span>
          </button>
        )}
        {canUndo ? (
          <button className="tile-undo" onClick={onUndo} disabled={busy}>
            <IconUndo />
            <span>{t.undo}</span>
            <span className="num undo-left">{countdown(undoLeft)}</span>
          </button>
        ) : (
          canReset && (
            <button className="icon-btn tile-menu" onClick={onMenu} aria-label={t.reset}>
              <IconDots />
            </button>
          )
        )}
      </header>

      {split ? (
        <div className="tank-timers" data-n={view.tanks.length}>
          {view.tanks.map((tk) => (
            <section key={tk.tank} className="tank-timer" data-phase={tk.phase} data-alarm={(tk.phase === 'expired' && alarming) || undefined}>
              <header className="tank-timer-head">
                <span className="tank-timer-name">
                  {t.tank} {tk.tank}
                </span>
                {onResetTank && tk.phase !== 'none' && (
                  <button className="tank-reset" onClick={() => onResetTank(tk)} aria-label={`${t.resetTank} ${tk.tank}`} title={t.resetTank}>
                    ↺
                  </button>
                )}
              </header>
              <div className="tank-timer-time">
                <div className="tile-big num" style={fitVars(tankTime(tk))}>
                  <FlipClock value={tankTime(tk)} />
                </div>
              </div>
              <div className="tank-timer-caption">
                <span>{tankCaption(tk)}</span>
                {tk.current && tk.phase !== 'none' && <span className="num">{clock(tk.current.t)}</span>}
              </div>
              <div className="tank-timer-bar" aria-hidden>
                <span style={{ transform: `scaleX(${tankProgress(tk)})` }} />
              </div>
            </section>
          ))}
        </div>
      ) : (
      <div className="tile-body">
        <div className="tile-ring">
          <Ring progress={phase === 'none' ? 0 : phase === 'expired' ? 1 : phase === 'brewing' ? view.progress : 1 - view.progress} />
        </div>
        <div className="tile-time">
          <div className="tile-big num" data-long={String(big).length > 7 || undefined} style={fitVars(String(big))}>
            <FlipClock value={String(big)} />
          </div>
          <div className="tile-caption">{caption}</div>
        </div>
      </div>
      )}

      {multiTank && !split && (
        <ul className="tile-tanks">
          {view.tanks.map((tk) => (
            <li key={tk.tank} data-phase={tk.phase} data-alarm={(tk.phase === 'expired' && alarming) || undefined}>
              <span className="tank-name">
                {t.tank} {tk.tank}
              </span>
              <span className="tank-state num">
                {tk.phase === 'none'
                  ? t.tankEmpty
                  : tk.phase === 'expired'
                    ? '+' + countdown(-tk.remaining)
                    : countdown(tk.remaining)}
              </span>
              {onResetTank &&
                (tk.phase !== 'none' ? (
                  <button className="tank-reset" onClick={() => onResetTank(tk)} aria-label={`${t.resetTank} ${tk.tank}`} title={t.resetTank}>
                    ↺
                  </button>
                ) : (
                  <span className="tank-reset tank-reset-gap" aria-hidden="true" />
                ))}
            </li>
          ))}
        </ul>
      )}

      <div className="tile-meta">
        {split ? (
          latest ? (
            <>
              <span className="num">
                {t.tank} {latest.k ?? 1}
              </span>
              <span className="tile-by">{latest.n}</span>
            </>
          ) : (
            <span>&nbsp;</span>
          )
        ) : current && phase !== 'none' ? (
          <>
            {isEspresso && current.d1 != null ? (
              <span className="num" dir="ltr">
                {formatDose(current.d1)} · {formatDose(current.d2)}
              </span>
            ) : (
              <span className="num">
                {t.started} {clock(current.t)}
              </span>
            )}
            <span className="tile-by">{current.n}</span>
            {onResetTank && !multiTank && view.tanks[0] && (
              <button className="tank-reset tank-reset-single" onClick={() => onResetTank(view.tanks[0])} aria-label={isEspresso ? t.resetEspresso : t.resetTank}>
                ↺ {isEspresso ? t.resetEspresso : t.resetTank}
              </button>
            )}
          </>
        ) : (
          <span>&nbsp;</span>
        )}
      </div>

      {service > 0 && !prompt && (
        <div className="tile-service num">{fmt(t.serviceLine, { n: service, g: formatGrams(serviceTenths(current!)) })}</div>
      )}
      {prompt && <div className="tile-prompt">{fmt(t.recalPrompt, { n: recent })}</div>}

      <div className="tile-actions">
        {onShot && isEspresso && current && phase !== 'none' && (
          <button className="btn btn-ghost tile-shot" onClick={onShot} disabled={busy}>
            {t.shotThrown}
          </button>
        )}
        <button className="btn btn-primary tile-cta" onClick={onPrimary} disabled={busy} data-busy={busy || undefined}>
          {cta}
        </button>
      </div>
    </article>
  );
});
