/**
 * Records a verified deployment as an annotated `server/YYYY-MM-DD` tag, the
 * last job of .github/workflows/server-production.yml. Create only: a tag is
 * never moved, and a second deployment that day gets `--r2`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

/** The day in Los Angeles, as `YYYY-MM-DD`. */
export function productionDay(timestamp) {
  const date = new Date(timestamp);
  assert.ok(Number.isFinite(date.getTime()), 'Supply a valid deployment timestamp');
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function nextTag(day, names) {
  const base = `server/${day}`;
  const pattern = new RegExp(`^${base}(?:--r([1-9][0-9]*))?$`);
  const revisions = names.map((name) => name.match(pattern)).filter(Boolean).map((match) => Number(match[1] ?? 1));
  return revisions.length ? `${base}--r${Math.max(...revisions) + 1}` : base;
}

function github(path, body) {
  const args = ['api', '--method', body ? 'POST' : 'GET', path, ...(body ? ['--input', '-'] : [])];
  const result = spawnSync('gh', args, { input: body && JSON.stringify(body), encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`GitHub refused ${path}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

export async function recordDeployment({ repository, sha, verifiedAt, deploymentId }, api = github) {
  assert.match(repository, /^[\w.-]+\/[\w.-]+$/);
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.match(deploymentId, /^[1-9]\d*\/[1-9]\d*$/);
  const day = productionDay(verifiedAt);
  const git = `repos/${repository}/git`;
  const marker = `Deployment: ${deploymentId}`;
  const refs = await api(`${git}/matching-refs/tags/server/${day}`);
  // The tag job run again, for a deployment it has already recorded.
  for (const ref of refs) {
    if (ref.object.type !== 'tag') continue;
    const tag = await api(`${git}/tags/${ref.object.sha}`);
    if (!tag.message.split('\n').includes(marker)) continue;
    assert.equal(tag.object.sha, sha, 'This deployment is already tagged at a different commit');
    return ref.ref.replace('refs/tags/', '');
  }
  const name = nextTag(day, refs.map((ref) => ref.ref.replace('refs/tags/', '')));
  const [run, attempt] = deploymentId.split('/');
  const tag = await api(`${git}/tags`, {
    tag: name,
    object: sha,
    type: 'commit',
    message: `Verified production deployment\n\n${marker}\nVerified at: ${new Date(verifiedAt).toISOString()}\nWorkflow: https://github.com/${repository}/actions/runs/${run}/attempts/${attempt}\n`,
  });
  await api(`${git}/refs`, { ref: `refs/tags/${name}`, sha: tag.sha });
  return name;
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY, BUILD_SHA, VERIFIED_AT, DEPLOYMENT_ID } = process.env;
  const name = await recordDeployment({
    repository: GITHUB_REPOSITORY,
    sha: BUILD_SHA,
    verifiedAt: VERIFIED_AT,
    deploymentId: DEPLOYMENT_ID,
  });
  console.log(`Recorded ${name}`);
  if (GITHUB_STEP_SUMMARY)
    appendFileSync(GITHUB_STEP_SUMMARY, `Deployed [${name}](https://github.com/${GITHUB_REPOSITORY}/tree/${name})\n`);
}
