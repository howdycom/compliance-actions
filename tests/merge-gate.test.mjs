import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate } from '../actions/merge-gate/evaluate.mjs';

const workflow = '.github/workflows/example.yml';
const context = 'release-lock';

function fixture() {
  const pr = { number: 7, head: { sha: 'head' }, base: { sha: 'base' } };
  return {
    number: pr.number,
    head: pr.head.sha,
    base: pr.base.sha,
    current: pr,
    requirements: { [workflow]: { event: 'pull_request', jobs: ['test'] } },
    runs: [{
      path: workflow, event: 'pull_request', head_sha: pr.head.sha, pull_requests: [pr],
      id: 2, run_attempt: 1, status: 'completed', conclusion: 'success',
      jobs: [{ name: 'test', conclusion: 'success' }],
    }],
    statusContext: context,
    statuses: [{ context, state: 'success' }],
  };
}

test('passes exact evidence and ignores stale revision, event, and attempt', () => {
  const evidence = fixture();
  const run = evidence.runs[0];
  evidence.runs.push(
    { ...run, head_sha: 'old', id: 9, conclusion: 'failure' },
    { ...run, event: 'push', id: 8, conclusion: 'failure' },
    { ...run, id: 1, conclusion: 'failure' },
  );
  assert.equal(evaluate(evidence).state, 'success');
});

test('waits on missing workflows or an active lock', () => {
  const evidence = fixture();
  evidence.statuses.unshift({ context, state: 'pending' });
  assert.equal(evaluate(evidence).state, 'pending');
  evidence.statuses.shift();
  evidence.runs = [];
  assert.equal(evaluate(evidence).state, 'pending');
});

test('rejects stale pull request snapshots and cancelled reruns', () => {
  const evidence = fixture();
  evidence.current = { ...evidence.current, base: { sha: 'new-base' } };
  assert.equal(evaluate(evidence).reason, 'revision-changed');
  const current = fixture();
  current.runs.push({ ...current.runs[0], run_attempt: 2, conclusion: 'cancelled' });
  assert.equal(evaluate(current).reason, 'workflow-failed');
});

test('rejects ambiguous jobs and explicit lock failure', () => {
  const evidence = fixture();
  evidence.runs[0].jobs.push({ ...evidence.runs[0].jobs[0] });
  assert.equal(evaluate(evidence).reason, 'job-failed');
  evidence.statuses[0].state = 'failure';
  assert.equal(evaluate(evidence).reason, 'lock-failed');
});

test('rejects snapshots that cannot prove which jobs or status to require', () => {
  for (const requirements of [
    {}, [], { [workflow]: { event: 'push', jobs: ['test'] } },
    { [workflow]: { event: 'pull_request', jobs: [] } },
    { [workflow]: { event: 'pull_request', jobs: ['test', 'test'] } },
  ]) {
    assert.deepEqual(evaluate({ ...fixture(), requirements }), {
      state: 'error', reason: 'invalid-evidence',
    });
  }
  assert.equal(evaluate({ ...fixture(), statuses: null }).reason, 'invalid-evidence');
  assert.equal(evaluate({ ...fixture(), statusContext: '' }).reason, 'invalid-evidence');
});
