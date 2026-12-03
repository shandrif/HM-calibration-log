# HM Calibration Log — notes for Claude sessions

## Deploying (read this first)

- Deploy only with `npm run deploy`. Never run `wrangler deploy` directly.
  The script tags every deploy with its git commit and refuses to deploy a branch that is
  missing the commit that is live now. Several sessions work on this app from different
  branches; a plain `wrangler deploy` from one branch silently removes the others' work from
  the live site (that is how the spoken expiry announcements were lost once).
- If the script stops because the live commit is on another branch, merge that branch first
  (`git fetch origin && git merge origin/<branch>`), test, then deploy.
- Use `npm run deploy -- --force` only when the person has confirmed the live work may be dropped.

## Expiry alarm

- Expired items are announced by voice: one clip per item and tank in `public/voice/v2/` (a new folder whenever the clips change, so tablets can't keep old cached ones)
  (`expired_<slot>[_t<tank>].mp3`), played by `src/lib/sound.ts`. Keep the voice as the alarm.
- The buzzer is only a last resort for a round in which a clip could not be played at all;
  the voice is tried again on the next round. Do not switch the alarm back to the buzzer.
