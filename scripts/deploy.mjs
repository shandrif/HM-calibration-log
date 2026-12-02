#!/usr/bin/env node
// Safe deploy: refuses to replace the live site with a build that is missing commits that are live.
//
// Why: several sessions work on this app from different branches. A plain `wrangler deploy` from a
// branch that lacks another branch's work silently removes that work from the live site (this is how
// the spoken expiry announcements disappeared). Every deploy made here is tagged with its git commit;
// the next deploy first checks that the live commit is already part of the branch being deployed.
//
// Usage: npm run deploy            (normal)
//        npm run deploy -- --force (only after a human confirms the live commits may be dropped)
import { execSync } from 'node:child_process';

const force = process.argv.includes('--force');
const sh = (cmd, opts = {}) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const fail = (msg) => {
  console.error(`\n✖ Deploy stopped: ${msg}\n`);
  process.exit(1);
};

// 1. the working tree must be committed, so the tag names exactly what is deployed
if (sh('git status --porcelain --untracked-files=no')) fail('commit your changes first (the deploy is tagged with the git commit).');
const head = sh('git rev-parse HEAD');
const branch = sh('git rev-parse --abbrev-ref HEAD');

// 2. find the commit that is live now
let liveSha = '';
try {
  const deps = JSON.parse(sh('npx wrangler deployments list --json'));
  const last = deps[deps.length - 1];
  const vid = last?.versions?.[0]?.version_id;
  const msg = last?.annotations?.['workers/message'] ?? '';
  let vmsg = '';
  if (vid) {
    try {
      vmsg = JSON.parse(sh(`npx wrangler versions view ${vid} --json`))?.annotations?.['workers/message'] ?? '';
    } catch {
      /* older wrangler: no versions view */
    }
  }
  liveSha = (/git:([0-9a-f]{7,40})/.exec(`${msg} ${vmsg}`) ?? [])[1] ?? '';
} catch (e) {
  fail(`could not read the live deployment (${String(e.message).split('\n')[0]}).`);
}

// 3. the live commit must already be in this branch
if (!liveSha) {
  console.warn('⚠ The live version has no git tag (deployed before this guard existed). Check by hand that nothing live is missing.');
} else {
  try {
    sh('git fetch --quiet origin');
  } catch {
    /* offline: check against what we have */
  }
  let known = true;
  try {
    sh(`git cat-file -e ${liveSha}^{commit}`);
  } catch {
    known = false;
  }
  const contained = known && (() => {
    try {
      sh(`git merge-base --is-ancestor ${liveSha} ${head}`);
      return true;
    } catch {
      return false;
    }
  })();
  if (!contained && !force) {
    let where = '';
    try {
      where = sh(`git branch -r --contains ${liveSha}`);
    } catch {
      /* unknown commit */
    }
    fail(
      `the live site runs commit ${liveSha.slice(0, 8)}, which is not in ${branch}.\n` +
        `  Deploying now would remove that work from the live site.\n` +
        (where ? `  It is on: ${where.replace(/\s+/g, ' ')}\n  Merge it first:  git merge ${where.split(/\s+/)[0]}\n` : '  Fetch the branch that has it and merge it first.\n') +
        `  (Only if a person confirms that work may be dropped: npm run deploy -- --force)`,
    );
  }
  console.log(`✓ Live commit ${liveSha.slice(0, 8)} is part of ${branch}.`);
}

// 4. build and deploy, tagged with this commit
execSync('npm run build', { stdio: 'inherit' });
const subject = sh('git log -1 --format=%s').replace(/["`$\\]/g, '').slice(0, 80);
execSync(`npx wrangler deploy --message "git:${head} ${branch}: ${subject}"`, { stdio: 'inherit' });
console.log(`\n✓ Deployed ${head.slice(0, 8)} from ${branch}.`);
