import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function evaluate(evidence) {
  const { number, head, base, current, requirements, runs, statuses, statusContext } = evidence;
  if (current.head.sha !== head || current.base.sha !== base || current.number !== number) {
    return { state: 'error', reason: 'revision-changed' };
  }

  const latest = new Map();
  for (const run of runs) {
    const path = run.path.split('@', 1)[0];
    if (!Object.hasOwn(requirements, path)) continue;
    const required = requirements[path];
    if (run.event !== required.event || run.head_sha !== head ||
        !run.pull_requests?.some(pr => pr.number === number && pr.base.sha === base)) continue;
    const previous = latest.get(path);
    if (!previous || run.id > previous.id ||
        (run.id === previous.id && run.run_attempt > previous.run_attempt)) {
      latest.set(path, run);
    }
  }

  for (const run of latest.values()) {
    if (run.status === 'completed' && run.conclusion !== 'success') {
      return { state: 'error', reason: 'workflow-failed' };
    }
  }

  const lock = statuses.find(item => item.context === statusContext);
  if (lock && lock.state !== 'pending' && lock.state !== 'success') {
    return { state: 'error', reason: 'lock-failed' };
  }

  if (!lock || lock.state === 'pending' ||
      Object.keys(requirements).some(path => latest.get(path)?.status !== 'completed')) {
    return { state: 'pending', reason: 'evidence-pending' };
  }

  for (const [path, required] of Object.entries(requirements)) {
    const run = latest.get(path);
    for (const name of required.jobs) {
      const matches = run.jobs.filter(job => job.name === name);
      const attempt = Math.max(0, ...matches.map(job => job.run_attempt ?? 1));
      const newest = matches.filter(job => (job.run_attempt ?? 1) === attempt);
      if (newest.length !== 1 || newest[0].conclusion !== 'success') {
        return { state: 'error', reason: 'job-failed' };
      }
    }
  }

  return { state: 'success', reason: 'evidence-succeeded' };
}

function main() {
  let decision;
  try {
    decision = evaluate(JSON.parse(readFileSync(process.env.EVIDENCE_PATH, 'utf8')));
  } catch {
    decision = { state: 'error', reason: 'invalid-evidence' };
  }
  console.log(`Merge gate decision: ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `state=${decision.state}\nreason=${decision.reason}\n`);
  }
  return decision.state === 'success' || process.env.ENFORCE === 'false' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
