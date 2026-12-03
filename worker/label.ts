import { batchCodeDay, cleanScannedBatch, normalizeBatch } from '../shared/config';

/** Model that reads bag labels (tested on the inkjet print of the roastery bags; runs in the free daily Workers AI allowance). */
export const LABEL_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';

const LABEL_PROMPT =
  'This is a photo of a coffee bag label; it may be rotated or upside down. Three inkjet-printed lines are on it: a lot code, then "PRD: DD/MM/YYYY", then "EXP: DD/MM/YYYY". ' +
  'Copy them exactly, character by character. The lot code has this structure: 2-4 capital letters, 2 digits (day), one capital letter A-L (month), 2 digits (year), one letter M or E, 3-4 digits, a dash, a number. Example: BRM18K26E3329-13. ' +
  'Reply with JSON only: {"batch": "...", "prd": "DD/MM/YYYY", "exp": "DD/MM/YYYY"}. Use "" for anything you cannot read.';

/** Chat request for one reading of the label photo (a data URL). */
export const labelRequest = (image: string) => ({
  messages: [{ role: 'user', content: [{ type: 'text', text: LABEL_PROMPT }, { type: 'image_url', image_url: { url: image } }] }],
  max_tokens: 120,
  temperature: 0.2,
});

/** "02/11/2026" (day first, as printed on the bags) -> "2026-11-02"; '' when not a real date. */
export function labelDay(v: unknown): string {
  const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(String(v ?? '').trim());
  if (!m) return '';
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCDate() !== d || dt.getUTCMonth() !== mo - 1) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export interface LabelRead {
  batch: string;
  prod: string;
  exp: string;
}

/** Model answer text -> cleaned fields; null when it holds no JSON. */
export function parseLabel(text: string, beanPrefixes: string[], allPrefixes: string[]): LabelRead | null {
  try {
    const raw = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? 'null') as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return null;
    return { batch: normalizeBatch(cleanScannedBatch(String(raw.batch ?? ''), beanPrefixes, allPrefixes)) ?? '', prod: labelDay(raw.prd), exp: labelDay(raw.exp) };
  } catch {
    return null;
  }
}

/** Most common non-empty value; on a tie `prefer` wins. */
function majority(vals: string[], prefer?: string | null): string {
  const n = new Map<string, number>();
  for (const v of vals) if (v) n.set(v, (n.get(v) ?? 0) + 1);
  let best = '';
  let top = 0;
  for (const [v, k] of n) if (k > top || (k === top && v === prefer)) [best, top] = [v, k];
  return best;
}

/**
 * Read the label with `ask` (one model call; null on failure).
 * A single reading of the dotted print is right most of the time but not always, and not always in the same field.
 * Read twice; if both agree, and the production day inside the code matches PRD, that is the answer. Otherwise read a
 * third time and take the majority per field (the day inside the code counts as one more vote for PRD).
 * On the roastery label, three readings gave the right answer every time; one reading did 50-90% of the time.
 */
export async function readBagLabel(ask: () => Promise<string | null>, beanPrefixes: string[], allPrefixes: string[]): Promise<(LabelRead & { reads: LabelRead[] }) | null> {
  const one = async () => {
    const text = await ask();
    return text === null ? null : parseLabel(text, beanPrefixes, allPrefixes);
  };
  const reads = (await Promise.all([one(), one()])).filter((r): r is LabelRead => r !== null);
  const settled =
    reads.length === 2 &&
    reads[0].batch === reads[1].batch &&
    reads[0].prod === reads[1].prod &&
    reads[0].exp === reads[1].exp &&
    (!batchCodeDay(reads[0].batch) || batchCodeDay(reads[0].batch) === reads[0].prod);
  if (!settled) {
    const third = await one();
    if (third) reads.push(third);
  }
  if (!reads.length) return null;
  const batch = majority(reads.map((r) => r.batch));
  const codeDay = batchCodeDay(batch);
  const prod = majority([...reads.map((r) => r.prod), ...(codeDay ? [codeDay] : [])], codeDay);
  const exp = majority(reads.map((r) => r.exp));
  return { batch, prod, exp, reads };
}
