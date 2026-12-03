import type { Worker as OcrWorker } from 'tesseract.js';
import { labelReadChecks, parseLabelText, type BeanKey } from '../../shared/config';
import { api } from './api';

/** Where the build puts the reader's files (see vite.config.ts). */
const OCR_BASE = '/ocr/5.1.1';

let workerP: Promise<OcrWorker> | null = null;
/** The on-device reader, loaded once (about 4 MB the first time, then from the offline cache). */
function ocrWorker(): Promise<OcrWorker> {
  workerP ??= (async () => {
    const { createWorker, OEM, PSM } = await import('tesseract.js');
    const w = await createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${OCR_BASE}/worker.min.js`,
      corePath: OCR_BASE,
      langPath: OCR_BASE,
      gzip: true,
      workerBlobURL: false,
    });
    await w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    return w;
  })().catch((e) => {
    workerP = null;
    throw e;
  });
  return workerP;
}

/** Start loading the reader in the background (when the batch sheet opens), so the first scan doesn't wait. */
export function warmLabelReader() {
  ocrWorker().catch(() => {});
}

let knownP: Promise<{ owners: Record<string, BeanKey>; families: string[] }> | null = null;
/** Batch code prefix -> bean (EGB espresso, ...) and prefix + product numbers in use ("EGB-0475"), from the stores' entries. */
function knownCodes() {
  knownP ??= api.scanPrefixes().catch((e) => {
    knownP = null;
    throw e;
  });
  return knownP;
}

/**
 * The label box turned by `deg` degrees (clockwise) as a grey image with stretched contrast, scaled so the three
 * printed lines are large enough for the reader (the print is dark grey dots on a green panel).
 */
function prepare(src: HTMLCanvasElement, deg: number): HTMLCanvasElement {
  const k = Math.min(3, Math.max(1, 420 / src.height));
  const w = src.width * k;
  const h = src.height * k;
  const rad = (deg * Math.PI) / 180;
  const sin = Math.abs(Math.sin(rad));
  const cos = Math.abs(Math.cos(rad));
  // big enough for the turned box, so the ends of the lines aren't cut off
  const c = document.createElement('canvas');
  c.width = Math.round(w * cos + h * sin);
  c.height = Math.round(w * sin + h * cos);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  // fill the corners with the label's own colour (a white corner reads as an edge)
  const avg = document.createElement('canvas');
  avg.width = avg.height = 1;
  const a = avg.getContext('2d', { willReadFrequently: true })!;
  a.drawImage(src, 0, 0, 1, 1);
  const [r0, g0, b0] = a.getImageData(0, 0, 1, 1).data;
  g.fillStyle = `rgb(${r0},${g0},${b0})`;
  g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2);
  g.rotate(rad);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, -w / 2, -h / 2, w, h);
  g.setTransform(1, 0, 0, 1, 0, 0);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  let lo = 255;
  let hi = 0;
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    d[i] = y;
    if (y < lo) lo = y;
    if (y > hi) hi = y;
  }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = Math.min(255, Math.max(0, ((d[i] - lo) / span) * 255));
  g.putImageData(img, 0, 0);
  return c;
}

/** Ways up to try, and small tilts for a bag held a little crooked (tried only when the level read wasn't enough). */
const TURNS = [0, 180];
const TILTS = [0, -3, 3, -6, 6];
/** The read found the PRD or EXP line: the bag is held this way up. */
const sawDates = (text: string) => /P\W?R\W?D|E\W?X\W?P/i.test(text);

export interface LabelResult {
  batch: string;
  prod: string;
  exp: string;
  /** the code belongs to another bean: the wrong bag was probably scanned */
  looksLike?: BeanKey;
  /** 'free' = read on the tablet; 'ai' = sent to the server's AI reader */
  how: 'free' | 'ai';
}

/**
 * Read the label box: first on the tablet (free, offline), the right way up and upside down; when that read doesn't
 * pass every check, send the box to the server's AI reader. Throws when neither could read it.
 */
export async function readLabelBox(box: HTMLCanvasElement, bean: BeanKey): Promise<LabelResult> {
  const t0 = performance.now();
  let owners: Record<string, BeanKey> = {};
  let text = '';
  try {
    const known = await knownCodes();
    owners = known.owners;
    const all = Object.keys(owners);
    const mine = all.filter((p) => owners[p] === bean);
    const w = await ocrWorker();
    // reads that pass every check except that no store has entered this code yet (a new product number)
    const newCodes = new Set<string>();
    turns: for (const turn of TURNS) {
      for (const tilt of TILTS) {
        const { data } = await w.recognize(prepare(box, turn + tilt));
        text += `\n~~ ${turn + tilt}\n${data.text}`;
        const r = parseLabelText(data.text, mine, all, known.families);
        let ok = labelReadChecks(r, known.families);
        if (!ok && labelReadChecks(r, known.families, true)) {
          // a new code: trusted once two separate reads (another tilt) give exactly the same code and dates
          const key = `${r.batch} ${r.prod} ${r.exp}`;
          ok = newCodes.has(key);
          newCodes.add(key);
        }
        if (ok) {
          const other = owners[r.batch.slice(0, 3)];
          const ms = Math.round(performance.now() - t0);
          void api.scanLog({ how: 'free', bean, ms, text: `${turn + tilt}: ${data.text}`, ...r }).catch(() => {});
          return { ...r, how: 'free', ...(other && other !== bean ? { looksLike: other } : {}) };
        }
        // no PRD / EXP line when level: the bag is probably the other way up, skip the tilts
        if (tilt === 0 && !sawDates(data.text)) continue turns;
      }
      // the dates were found this way up: the other way up won't read better
      break;
    }
  } catch (e) {
    text += `\n[reader error] ${String(e)}`;
  }
  void api.scanLog({ how: 'free-miss', bean, ms: Math.round(performance.now() - t0), text: text.slice(-1500) }).catch(() => {});
  const r = await api.scanBag(box.toDataURL('image/jpeg', 0.9), bean);
  return { ...r, how: 'ai' };
}
