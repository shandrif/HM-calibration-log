// Alarm sound.
//
// The expiry buzzer is a generated WAV played through an <audio> element on loop. Compared with
// Web Audio oscillators this is far more reliable on phones:
//  * iPhone's silent switch mutes Web Audio but not media playback (we also set audioSession to
//    "playback" where supported),
//  * an element that has been played once inside a tap may be played again later without a tap,
//    even after the screen was locked or the app was in the background.
// Browsers only allow sound after a user gesture, so unlockAudio() runs on every tap until it works.
// Short chimes (batch ready / expiring soon) still use Web Audio.

let ctx: AudioContext | null = null;
let alarmEl: HTMLAudioElement | null = null;
let unlocked = false;
let alarmWanted = false;
const listeners = new Set<(blocked: boolean) => void>();
let blocked = false;
// Voice announcements (expiry): the same <audio> element plays the clips one after another and repeats until stopAlarm().
// If a clip can't load or play, the buzzer takes over so an expiry is never silent.
let buzzerUrl = '';
let voiceClips: string[] = [];
let voiceRun = 0;
let voiceRunning = false;

function setBlocked(v: boolean) {
  if (blocked === v) return;
  blocked = v;
  listeners.forEach((l) => l(v));
}
/** Subscribe to "the alarm should be sounding but the browser blocks audio". */
export function onSoundBlocked(l: (blocked: boolean) => void) {
  listeners.add(l);
  l(blocked);
  return () => {
    listeners.delete(l);
  };
}

/** 2-second loop: four loud alternating square-wave pulses, then a short pause. 16-bit mono WAV. */
function buzzerWav(): string {
  const rate = 22050;
  const seconds = 2;
  const n = rate * seconds;
  const data = new Int16Array(n);
  const pulses = [988, 740, 988, 740];
  pulses.forEach((freq, i) => {
    const start = Math.floor((0.02 + i * 0.22) * rate);
    const len = Math.floor(0.17 * rate);
    for (let k = 0; k < len; k++) {
      const t = k / rate;
      const sq = Math.sin(2 * Math.PI * freq * t) >= 0 ? 1 : -1;
      const sub = Math.sin(2 * Math.PI * (freq / 2) * t) >= 0 ? 1 : -1;
      const env = Math.min(1, k / 80, (len - k) / 80); // tiny fade to avoid clicks
      data[start + k] = Math.round((sq * 0.7 + sub * 0.3) * env * 32000);
    }
  });
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  new Int16Array(buf, 44).set(data);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

function element(): HTMLAudioElement {
  if (!alarmEl) {
    buzzerUrl = buzzerWav();
    alarmEl = new Audio(buzzerUrl);
    alarmEl.loop = true;
    alarmEl.preload = 'auto';
    alarmEl.setAttribute('playsinline', '');
  }
  return alarmEl;
}

/** Call from a tap. Safe to call many times. */
export function unlockAudio() {
  try {
    const nav = navigator as unknown as { audioSession?: { type: string } };
    if (nav.audioSession) nav.audioSession.type = 'playback'; // iOS 17+: ignore the silent switch
  } catch {
    /* ignore */
  }
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (AC) {
    if (!ctx) ctx = new AC();
    if (ctx.state !== 'running') void ctx.resume().catch(() => {});
  }
  const el = element();
  preloadVoice();
  if (alarmWanted) {
    // the alarm is due right now: start it from this tap
    void playAlarm();
    return;
  }
  if (unlocked) return;
  el.muted = true;
  el.play()
    .then(() => {
      unlocked = true;
      el.muted = false;
      if (alarmWanted) return; // an alarm started meanwhile: keep it playing
      el.pause();
      el.currentTime = 0;
    })
    .catch(() => {
      el.muted = false;
    });
}

export const audioReady = () => unlocked;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- voice clips are kept in memory, so a network blip or a slow cache can't silence an announcement
const clipBlobs = new Map<string, Promise<string>>();
/** Object URL for a clip, fetched once and kept for the life of the page. Falls back to the plain URL. */
function clipUrl(url: string): Promise<string> {
  let p = clipBlobs.get(url);
  if (!p) {
    p = fetch(url, { cache: 'force-cache' })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((b) => URL.createObjectURL(b))
      .catch(() => {
        clipBlobs.delete(url); // try again next time
        return url;
      });
    clipBlobs.set(url, p);
  }
  return p;
}
/** Load every announcement ahead of time (called once audio is unlocked). */
let preloaded = false;
export function preloadVoice() {
  if (preloaded) return;
  preloaded = true;
  const names = ['espresso', 'espresso_hot', 'espresso_cold'].concat(
    ['hot_drip', 'iced_drip'].flatMap((st) => ['ethiopian', 'brazilian'].flatMap((b) => [`${st}_${b}`, ...[1, 2, 3, 4, 5, 6].map((n) => `${st}_${b}_t${n}`)])),
  );
  for (const n of names) {
    void clipUrl(`/voice/expired_${n}.mp3`);
    void clipUrl(`/voice/soon_${n}.mp3`);
  }
}

type ClipResult = 'ended' | 'blocked' | 'interrupted' | 'failed';
/** Play one clip to the end. 'blocked' = the browser wants a tap; 'interrupted' = a newer play/pause cut it off
 *  (harmless, just play it again); 'failed' = missing, can't decode, or stalled. */
async function playClip(el: HTMLAudioElement, url: string): Promise<ClipResult> {
  const src = await clipUrl(url);
  return new Promise((resolve) => {
    let settled = false;
    // listeners belong to this clip only, so a newer clip's handlers are never removed by this one
    const onEnded = () => done('ended');
    const onError = () => done('failed');
    const done = (r: ClipResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('error', onError);
      resolve(r);
    };
    // a clip is a few seconds long: if it neither ends nor errors in 20 s, it stalled
    const timer = setTimeout(() => done('failed'), 20000);
    el.loop = false;
    el.muted = false;
    el.volume = 1;
    el.addEventListener('ended', onEnded);
    el.addEventListener('error', onError);
    if (el.src !== src) el.src = src;
    el.currentTime = 0;
    el.play().then(
      () => {
        unlocked = true;
        setBlocked(false);
      },
      (e: unknown) => {
        const name = (e as { name?: string })?.name;
        done(name === 'NotAllowedError' ? 'blocked' : name === 'AbortError' ? 'interrupted' : 'failed');
      },
    );
  });
}

/** One clip, as reliably as possible: retry, then the item's announcement without the tank number. */
async function sayClip(el: HTMLAudioElement, url: string, run: number): Promise<'ok' | 'blocked' | 'failed' | 'stopped'> {
  const generic = url.replace(/_t\d+\.mp3$/, '.mp3');
  const tries = generic !== url ? [url, url, generic, generic] : [url, url, url];
  for (const u of tries) {
    if (!alarmWanted || run !== voiceRun) return 'stopped';
    let r = await playClip(el, u);
    if (r === 'interrupted' && alarmWanted && run === voiceRun) r = await playClip(el, u); // cut off by a newer call: once more
    if (r === 'ended') return 'ok';
    if (r === 'blocked') return 'blocked';
    if (run !== voiceRun) return 'stopped';
    clipBlobs.delete(u); // reload the file on the next try
    await sleep(400);
  }
  return 'failed';
}

/** Two seconds of buzzer, only when a clip really could not be played this round. The voice is tried again next round. */
async function buzzOnce(el: HTMLAudioElement) {
  el.loop = false;
  if (el.src !== buzzerUrl) el.src = buzzerUrl;
  el.currentTime = 0;
  try {
    await el.play();
    await sleep(2100);
  } catch {
    /* ignore */
  }
  el.pause();
}

async function voiceLoop() {
  if (voiceRunning) return;
  voiceRunning = true;
  const run = ++voiceRun;
  const el = element();
  if ('vibrate' in navigator) navigator.vibrate?.([300, 120, 300]);
  try {
    while (alarmWanted && run === voiceRun && voiceClips.length) {
      for (const url of [...voiceClips]) {
        if (!alarmWanted || run !== voiceRun) return;
        const r = await sayClip(el, url, run);
        if (r === 'stopped') return;
        if (r === 'blocked') {
          setBlocked(true); // the UI shows "tap to turn on sound"; the next tap restarts the voice
          return;
        }
        if (r === 'failed') await buzzOnce(el); // never silent; the voice is tried again on the next round
        await sleep(700);
        // a 5-minute warning that came in meanwhile is said once, between the expiry announcements
        while (pendingSoon.length && alarmWanted && run === voiceRun) {
          await saySoon(el, pendingSoon.shift()!);
          await sleep(700);
        }
      }
      await sleep(2500);
    }
  } finally {
    if (run === voiceRun) voiceRunning = false;
  }
}

async function playAlarm() {
  if (voiceClips.length) {
    void voiceLoop();
    return;
  }
  const el = element();
  if (el.src !== buzzerUrl) el.src = buzzerUrl;
  el.loop = true;
  el.muted = false;
  el.volume = 1;
  try {
    if (el.paused) {
      el.currentTime = 0;
      await el.play();
    }
    unlocked = true;
    setBlocked(false);
  } catch {
    setBlocked(true); // the UI shows a big "tap to turn on sound" button
  }
  if ('vibrate' in navigator) navigator.vibrate?.([300, 120, 300, 120, 300]);
}

/** Spoken file for an expired item: slot like "hot_drip:ethiopian" or "espresso_hot", tank number only when the store has several. */
export const expiredClip = (slot: string, tank: number | null) => `/voice/expired_${slot.replace(':', '_')}${tank ? `_t${tank}` : ''}.mp3`;

/** Repeats until stopAlarm(): the voice clips in turn when given, otherwise the buzzer. Safe to call again with a new list. */
export function startAlarm(clips: string[] = []) {
  const changed = clips.join(',') !== voiceClips.join(',');
  alarmWanted = true;
  voiceClips = clips;
  preloadVoice();
  if (changed || !clips.length) {
    // a new list of expired items: stop the current round and announce the new list from the start
    voiceRun++;
    voiceRunning = false;
  }
  void playAlarm();
}

export function stopAlarm() {
  const wasSounding = alarmWanted;
  alarmWanted = false;
  voiceClips = [];
  voiceRun++;
  voiceRunning = false;
  setBlocked(false);
  // only silence the alarm itself: a 5-minute warning that is being said keeps playing
  if (wasSounding && alarmEl && !alarmEl.paused) alarmEl.pause();
  if (wasSounding && alarmEl) alarmEl.currentTime = 0;
  if ('vibrate' in navigator) navigator.vibrate?.(0);
  if (pendingSoon.length) void soonLoop();
}

// ---- 5-minute warnings: said once per item when it has five minutes left (no repeat, no buzzer)
let pendingSoon: string[] = [];
let soonRunning = false;

/** Spoken 5-minute warning for an item: same naming as expiredClip. */
export const soonClip = (slot: string, tank: number | null) => `/voice/soon_${slot.replace(':', '_')}${tank ? `_t${tank}` : ''}.mp3`;

/** Say each warning once. While an expiry alarm is sounding, they are said between its announcements. */
export function announceSoon(clips: string[]) {
  for (const c of clips) if (!pendingSoon.includes(c)) pendingSoon.push(c);
  preloadVoice();
  if (alarmWanted && voiceClips.length) return; // the alarm loop picks them up
  void soonLoop();
}

/** One warning: tried twice; if it still can't play, the soft "expiring soon" chime instead. */
async function saySoon(el: HTMLAudioElement, url: string) {
  for (let i = 0; i < 2; i++) {
    let r = await playClip(el, url);
    if (r === 'interrupted' && !alarmWanted) r = await playClip(el, url);
    if (r === 'ended') return;
    if (r === 'blocked' || alarmWanted) break; // no sound allowed yet, or the expiry alarm took over the speaker
    clipBlobs.delete(url);
    await sleep(400);
  }
  if (!alarmWanted) chime('soon');
}

async function soonLoop() {
  if (soonRunning) return;
  soonRunning = true;
  const el = element();
  try {
    while (pendingSoon.length && !alarmWanted) {
      await saySoon(el, pendingSoon.shift()!);
      await sleep(700);
    }
  } finally {
    soonRunning = false;
  }
}

/** If the page comes back to the foreground while an alarm is due, make sure it is sounding. */
export function resumeAlarmIfNeeded() {
  if (alarmWanted) void playAlarm();
}

function beep(freq: number, start: number, dur: number, type: OscillatorType = 'square', vol = 0.9) {
  if (!ctx) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(vol, start + 0.01);
  g.gain.setValueAtTime(vol, start + dur - 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(ctx.destination);
  o.start(start);
  o.stop(start + dur + 0.02);
}

/** Two soft notes: batch is ready / expiring soon. */
export function chime(kind: 'ready' | 'soon') {
  if (!ctx) return;
  if (ctx.state !== 'running') void ctx.resume().catch(() => {});
  const t = ctx.currentTime + 0.02;
  if (kind === 'ready') {
    beep(784, t, 0.18, 'sine', 0.5);
    beep(1175, t + 0.16, 0.35, 'sine', 0.45);
  } else {
    beep(880, t, 0.2, 'triangle', 0.6);
    beep(660, t + 0.22, 0.3, 'triangle', 0.6);
  }
}

/** Plays the real expiry announcement once (from the More screen). */
export function testSound() {
  startAlarm([expiredClip('espresso', null)]); // called straight from the tap, so the browser allows it
  setTimeout(stopAlarm, 7500);
}

// ---- TEMPORARY voice test (Aqiq only, from the More screen): play any clip, or all of them one by one.
// Uses its own <audio> element so it never touches the expiry alarm.
let testEl: HTMLAudioElement | null = null;
let testRun = 0;
/** Plays the clips in order; onClip(i) as each starts, onClip(-1) when done or stopped. Call from a tap. */
export async function playVoiceTest(urls: string[], onClip: (i: number) => void) {
  const run = ++testRun;
  if (!testEl) {
    testEl = new Audio();
    testEl.setAttribute('playsinline', '');
  }
  const el = testEl;
  for (let i = 0; i < urls.length && run === testRun; i++) {
    onClip(i);
    el.src = urls[i];
    try {
      await el.play();
      await new Promise<void>((res) => {
        const end = () => {
          el.removeEventListener('ended', end);
          el.removeEventListener('error', end);
          el.removeEventListener('pause', end);
          res();
        };
        el.addEventListener('ended', end);
        el.addEventListener('error', end);
        el.addEventListener('pause', end);
      });
    } catch {
      /* skip a clip that can't play */
    }
    if (run === testRun && i < urls.length - 1) await sleep(600);
  }
  if (run === testRun) onClip(-1);
}
export function stopVoiceTest() {
  testRun++;
  testEl?.pause();
}
