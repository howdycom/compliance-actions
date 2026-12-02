import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { GitHub, GitHubError } from '../src/lib/github.mjs'
import { evaluate, jobProblems, latestRuns } from '../src/merge-gate/evaluate.mjs'
import { run, selectTargets } from '../src/merge-gate/main.mjs'
import { applies, parsePolicy, protectedChanges } from '../src/merge-gate/policy.mjs'

const REPO = 'acme/app'
const BASE = 'b'.repeat(40)
const HEAD = 'a'.repeat(40)
const POLICY_PATH = '.github/compliance/merge-gate.json'

/** @param {Record<string, unknown>} policy */
function encode(policy) {
  return { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(policy)).toString('base64') }
}

/**
 * A fake GitHub keyed by "METHOD path-without-query". Values are bodies or
 * functions of (url, body). `{ status, text }` simulates an HTTP error.
 *
 * @param {Record<string, unknown>} routes
 */
function fakeGitHub(routes) {
  /** @type {Array<{ method: string, path: string, body: any }>} */
  const calls = []
  const fetchImpl = async (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
    const path = url.replace('https://api.github.com', '').replace(`/repos/${REPO}`, '')
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method: String(init.method), path, body })
    const key = `${init.method} ${path.split('?')[0]}`
    let value = routes[key]
    if (typeof value === 'function') value = value(path, body)
    if (value === undefined) {
      if (init.method === 'POST' && key.startsWith('POST /statuses/')) value = {}
      else value = { status: 404, text: `no route ${key}` }
    }
    if (value && typeof value === 'object' && 'status' in value && 'text' in value) {
      const { status, text } = /** @type {{ status: number, text: string }} */ (value)
      return { ok: false, status, text: async () => text, json: async () => ({}) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(value), json: async () => value }
  }
  return { fetchImpl, calls, api: new GitHub({ repository: REPO, token: 't', fetchImpl }) }
}

const BASIC_POLICY = {
  required: [
    { workflow: '.github/workflows/ci.yml', jobs: ['Lint', 'Test (24)'] },
    { workflow: '.github/workflows/docs.yml', paths: ['docs/**'] },
  ],
  'required-statuses': ['deploy-lock'],
}

/** @param {Partial<Record<string, unknown>>} [overrides] */
function routes(overrides = {}) {
  return {
    'GET ': { full_name: REPO },
    'GET /pulls/7': { number: 7, state: 'open', head: { sha: HEAD, repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } } },
    'GET /pulls': [{ number: 7, head: { sha: HEAD } }, { number: 8, head: { sha: 'c'.repeat(40) } }],
    'GET /git/ref/heads/main': { object: { sha: BASE } },
    [`GET /compare/${BASE}...${HEAD}`]: { merge_base_commit: { sha: BASE } },
    [`GET /contents/${POLICY_PATH}`]: encode(BASIC_POLICY),
    [`GET /git/trees/${BASE}`]: { truncated: false, tree: [{ path: 'src/a.ts', type: 'blob', mode: '100644', sha: '1' }] },
    [`GET /git/trees/${HEAD}`]: { truncated: false, tree: [{ path: 'src/a.ts', type: 'blob', mode: '100644', sha: '2' }] },
    'GET /actions/runs': {
      workflow_runs: [
        { id: 10, run_attempt: 1, path: '.github/workflows/ci.yml', event: 'pull_request', head_sha: HEAD, status: 'completed', conclusion: 'failure', pull_requests: [{ number: 7, base: { sha: BASE } }] },
        { id: 11, run_attempt: 2, path: '.github/workflows/ci.yml@refs/pull/7/merge', event: 'pull_request', head_sha: HEAD, status: 'completed', conclusion: 'success', pull_requests: [{ number: 7, base: { sha: BASE } }] },
      ],
    },
    [`GET /commits/${HEAD}/statuses`]: [{ context: 'deploy-lock', state: 'success' }, { context: 'deploy-lock', state: 'failure' }],
    'GET /actions/runs/11/jobs': {
      jobs: [
        { name: 'Lint', conclusion: 'failure', run_attempt: 1 },
        { name: 'Lint', conclusion: 'success', run_attempt: 2 },
        { name: 'Test (24)', conclusion: 'success', run_attempt: 2 },
      ],
    },
    ...overrides,
  }
}

const OPTIONS = { number: 7, baseBranch: 'main', policyPath: POLICY_PATH, requireUpToDate: true, log: () => {} }

describe('policy', () => {
  it('parses a policy and always protects itself', () => {
    const policy = parsePolicy(JSON.stringify(BASIC_POLICY), POLICY_PATH)
    assert.equal(policy.required[0].event, 'pull_request')
    assert.deepEqual(policy.requiredStatuses, ['deploy-lock'])
    assert.ok(policy.protectedPaths.includes(POLICY_PATH))
    assert.ok(policy.protectedPaths.includes('.github/workflows/**'))
  })

  it('rejects malformed policies', () => {
    const cases = [
      ['not json', /not valid JSON/],
      ['[]', /JSON object/],
      ['{"required":[],"extra":1}', /unknown keys/],
      ['{"required":{}}', /must be a list/],
      ['{"required":[]}', /at least one/],
      ['{"required":[1]}', /must be an object/],
      ['{"required":[{"workflow":"ci.yml"}]}', /\.workflow must be/],
      ['{"required":[{"workflow":".github/workflows/a.yml","x":1}]}', /unknown keys/],
      ['{"required":[{"workflow":".github/workflows/a.yml","event":"push"}]}', /\.event must be/],
      ['{"required":[{"workflow":".github/workflows/a.yml"},{"workflow":".github/workflows/a.yml"}]}', /repeats/],
      ['{"required":[{"workflow":".github/workflows/a.yml","always":"yes"}]}', /always must be/],
      ['{"required":[{"workflow":".github/workflows/a.yml","jobs":[]}]}', /non-empty list/],
      ['{"required":[{"workflow":".github/workflows/a.yml","paths":["src/[a]"]}]}', /Unsupported path pattern/],
    ]
    for (const [text, pattern] of cases) assert.throws(() => parsePolicy(String(text), POLICY_PATH), pattern, String(text))
  })

  it('applies GitHub filter semantics', () => {
    const entry = parsePolicy(
      JSON.stringify({ required: [{ workflow: '.github/workflows/a.yml', branches: ['main', 'release/**'], 'branches-ignore': ['release/old'], paths: ['src/**', '!src/gen/**'], 'paths-ignore': ['**/*.md'] }] }),
      POLICY_PATH,
    ).required[0]
    assert.equal(applies(entry, 'main', ['src/a.ts']), true)
    assert.equal(applies(entry, 'release/1', ['src/a.ts']), true)
    assert.equal(applies(entry, 'release/old', ['src/a.ts']), false)
    assert.equal(applies(entry, 'dev', ['src/a.ts']), false)
    assert.equal(applies(entry, 'main', ['src/gen/x.ts']), false)
    assert.equal(applies(entry, 'main', ['src/README.md']), false)
    assert.equal(applies({ ...entry, always: true }, 'dev', []), true)
  })

  it('lists protected changes with ordered excludes', () => {
    const policy = parsePolicy(JSON.stringify({ required: [{ workflow: '.github/workflows/a.yml' }], 'protected-paths': ['.github/**', '!.github/ISSUE_TEMPLATE/**'] }), POLICY_PATH)
    assert.deepEqual(protectedChanges(policy, ['.github/workflows/a.yml', '.github/ISSUE_TEMPLATE/bug.md', 'src/a.ts', POLICY_PATH]), [
      '.github/workflows/a.yml',
      POLICY_PATH,
    ])
  })
})

describe('runs and jobs', () => {
  it('keeps the newest associated attempt and accepts fork runs', () => {
    const runs = latestRuns(
      [
        { id: 1, run_attempt: 1, path: 'p', event: 'pull_request', head_sha: HEAD, pull_requests: [{ number: 7, base: { sha: BASE } }] },
        { id: 1, run_attempt: 2, path: 'p', event: 'pull_request', head_sha: HEAD, pull_requests: [{ number: 7, base: { sha: BASE } }] },
        { id: 2, run_attempt: 1, path: 'p', event: 'pull_request', head_sha: HEAD, pull_requests: [{ number: 7, base: { sha: 'old' } }] },
        { id: 3, run_attempt: 1, path: 'p', event: 'pull_request', head_sha: 'x', pull_requests: [] },
        { id: 4, run_attempt: 1, path: 'f', event: 'pull_request', head_sha: HEAD, pull_requests: [], head_repository: { full_name: 'fork/app' }, repository: { full_name: REPO } },
        { id: 5, run_attempt: 1, path: 'g', event: 'pull_request', head_sha: HEAD, pull_requests: [], head_repository: { full_name: REPO }, repository: { full_name: REPO } },
      ],
      { number: 7, head: HEAD, baseSha: BASE, headRepo: 'fork/app' },
    )
    assert.equal(runs.get('p#pull_request').run_attempt, 2)
    assert.equal(runs.get('f#pull_request').id, 4)
    assert.equal(runs.has('g#pull_request'), false)
  })

  it('checks named jobs on the newest attempt', () => {
    const jobs = [
      { name: 'A', conclusion: 'failure', run_attempt: 1 },
      { name: 'A', conclusion: 'success', run_attempt: 2 },
      { name: 'B', conclusion: 'skipped', run_attempt: 2 },
      { name: 'C', conclusion: 'success', run_attempt: 2 },
      { name: 'C', conclusion: 'success', run_attempt: 2 },
    ]
    assert.deepEqual(jobProblems(jobs, ['A']), [])
    assert.deepEqual(jobProblems(jobs, ['B', 'C', 'D']), ['B (skipped)', 'C (ambiguous)', 'D (missing)'])
  })

  it('checks every job when none are named', () => {
    assert.deepEqual(jobProblems([{ name: 'A', conclusion: 'success' }, { name: 'B', conclusion: 'skipped' }], null), [])
    assert.deepEqual(jobProblems([{ name: 'A', conclusion: 'cancelled' }], null), ['A (cancelled)', 'no job succeeded'])
    assert.deepEqual(jobProblems([], null), ['no job succeeded'])
  })
})

describe('evaluate', () => {
  it('succeeds when every applicable requirement passed', async () => {
    const { api } = fakeGitHub(routes())
    const verdict = await evaluate(api, OPTIONS)
    assert.equal(verdict.state, 'success', verdict.description)
    assert.equal(verdict.head, HEAD)
  })

  it('requires path-filtered workflows when their paths change', async () => {
    const { api } = fakeGitHub(routes({ [`GET /git/trees/${HEAD}`]: { truncated: false, tree: [{ path: 'docs/a.md', type: 'blob', mode: '100644', sha: '3' }] } }))
    const verdict = await evaluate(api, OPTIONS)
    assert.equal(verdict.state, 'pending')
    assert.match(verdict.description, /docs\.yml/)
  })

  it('fails when the branch is behind the base', async () => {
    const { api } = fakeGitHub(routes({ [`GET /compare/${BASE}...${HEAD}`]: { merge_base_commit: { sha: 'd'.repeat(40) } } }))
    const verdict = await evaluate(api, OPTIONS)
    assert.equal(verdict.state, 'failure')
    assert.match(verdict.description, /behind main/)
  })

  it('allows a stale branch when up-to-date is not required', async () => {
    const mergeBase = 'd'.repeat(40)
    const { api } = fakeGitHub(
      routes({
        [`GET /compare/${BASE}...${HEAD}`]: { merge_base_commit: { sha: mergeBase } },
        [`GET /git/trees/${mergeBase}`]: { truncated: false, tree: [] },
      }),
    )
    const verdict = await evaluate(api, { ...OPTIONS, requireUpToDate: false })
    assert.equal(verdict.state, 'success', verdict.description)
  })

  it('fails when the pull request changes check definitions', async () => {
    const { api } = fakeGitHub(routes({ [`GET /git/trees/${HEAD}`]: { truncated: false, tree: [{ path: '.github/workflows/ci.yml', type: 'blob', mode: '100644', sha: '9' }] } }))
    const verdict = await evaluate(api, OPTIONS)
    assert.equal(verdict.state, 'failure')
    assert.match(verdict.description, /check definitions.*ci\.yml/)
  })

  it('fails on a failed workflow, a failed status, or a failed job', async () => {
    const failedRun = fakeGitHub(
      routes({
        'GET /actions/runs': { workflow_runs: [{ id: 11, run_attempt: 1, path: '.github/workflows/ci.yml', event: 'pull_request', head_sha: HEAD, status: 'completed', conclusion: 'cancelled', pull_requests: [{ number: 7, base: { sha: BASE } }] }] },
      }),
    )
    assert.match((await evaluate(failedRun.api, OPTIONS)).description, /ci\.yml \(cancelled\)/)

    const failedStatus = fakeGitHub(routes({ [`GET /commits/${HEAD}/statuses`]: [{ context: 'deploy-lock', state: 'error' }] }))
    assert.match((await evaluate(failedStatus.api, OPTIONS)).description, /deploy-lock \(error\)/)

    const failedJob = fakeGitHub(routes({ 'GET /actions/runs/11/jobs': { jobs: [{ name: 'Lint', conclusion: 'success' }] } }))
    const verdict = await evaluate(failedJob.api, OPTIONS)
    assert.equal(verdict.state, 'failure')
    assert.match(verdict.description, /Test \(24\) \(missing\)/)
  })

  it('stays pending while evidence is incomplete', async () => {
    const { api } = fakeGitHub(routes({ [`GET /commits/${HEAD}/statuses`]: [{ context: 'deploy-lock', state: 'pending' }], 'GET /actions/runs': { workflow_runs: [] } }))
    const verdict = await evaluate(api, OPTIONS)
    assert.equal(verdict.state, 'pending')
    assert.match(verdict.description, /ci\.yml, status deploy-lock/)
  })

  it('stays pending when the base or head moves during evaluation', async () => {
    let baseCalls = 0
    const moved = fakeGitHub(routes({ 'GET /git/ref/heads/main': () => ({ object: { sha: baseCalls++ ? 'e'.repeat(40) : BASE } }) }))
    assert.match((await evaluate(moved.api, OPTIONS)).description, /moved/)

    let prCalls = 0
    const updated = fakeGitHub(
      routes({
        'GET /pulls/7': () => ({ number: 7, head: { sha: prCalls++ ? 'f'.repeat(40) : HEAD, repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } } }),
      }),
    )
    assert.match((await evaluate(updated.api, OPTIONS)).description, /updated during evaluation/)
  })

  it('fails on a missing, unreadable or invalid policy', async () => {
    const missing = fakeGitHub(routes({ [`GET /contents/${POLICY_PATH}`]: { status: 404, text: 'Not Found' } }))
    assert.match((await evaluate(missing.api, OPTIONS)).description, /does not exist/)
    const folder = fakeGitHub(routes({ [`GET /contents/${POLICY_PATH}`]: [] }))
    assert.match((await evaluate(folder.api, OPTIONS)).description, /not a readable file/)
    const invalid = fakeGitHub(routes({ [`GET /contents/${POLICY_PATH}`]: encode({ required: [] }) }))
    assert.match((await evaluate(invalid.api, OPTIONS)).description, /at least one/)
    const outage = fakeGitHub(routes({ [`GET /contents/${POLICY_PATH}`]: { status: 502, text: 'bad gateway' } }))
    await assert.rejects(evaluate(outage.api, OPTIONS), GitHubError)
  })

  it('fails on a truncated tree or a foreign base', async () => {
    const truncated = fakeGitHub(routes({ [`GET /git/trees/${HEAD}`]: { truncated: true, tree: [] } }))
    assert.match((await evaluate(truncated.api, OPTIONS)).description, /too large/)
    const other = fakeGitHub(routes({ 'GET /pulls/7': { head: { sha: HEAD }, base: { ref: 'dev', repo: { full_name: REPO } } } }))
    assert.match((await evaluate(other.api, OPTIONS)).description, /does not target main/)
    const noHead = fakeGitHub(routes({ 'GET /pulls/7': { head: {} } }))
    await assert.rejects(evaluate(noHead.api, OPTIONS), /no head commit/)
    const badBase = fakeGitHub(routes({ 'GET /git/ref/heads/main': { object: {} } }))
    await assert.rejects(evaluate(badBase.api, OPTIONS), /Could not resolve branch/)
    const badCompare = fakeGitHub(routes({ [`GET /compare/${BASE}...${HEAD}`]: {} }))
    await assert.rejects(evaluate(badCompare.api, OPTIONS), /merge base/)
  })
})

describe('selectTargets', () => {
  it('picks pull requests by event', async () => {
    const { api } = fakeGitHub(routes())
    const base = { baseBranch: 'main', prNumber: null }
    assert.deepEqual(await selectTargets(api, { ...base, eventName: 'pull_request_target', event: { pull_request: { number: 3, base: { ref: 'main' } } } }), [3])
    assert.deepEqual(await selectTargets(api, { ...base, eventName: 'pull_request_target', event: { pull_request: { number: 3, base: { ref: 'dev' } } } }), [])
    assert.deepEqual(await selectTargets(api, { ...base, eventName: 'workflow_run', event: { workflow_run: { head_sha: HEAD } } }), [7])
    assert.deepEqual(await selectTargets(api, { ...base, eventName: 'workflow_run', event: {} }), [])
    assert.deepEqual(await selectTargets(api, { ...base, eventName: 'push', event: {} }), [7, 8])
    assert.deepEqual(await selectTargets(api, { ...base, prNumber: 9, eventName: 'issues', event: {} }), [9])
    await assert.rejects(selectTargets(api, { ...base, eventName: 'issues', event: {} }), /Unsupported event/)
  })
})

describe('run', () => {
  /** @param {Record<string, unknown>} [overrides] */
  function env(overrides = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'gate-'))
    const output = join(dir, 'out')
    writeFileSync(output, '')
    const event = join(dir, 'event.json')
    writeFileSync(event, JSON.stringify({ pull_request: { number: 7, base: { ref: 'main' } } }))
    return {
      output,
      env: {
        GITHUB_REPOSITORY: REPO,
        GITHUB_EVENT_NAME: 'pull_request_target',
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_RUN_ID: '1',
        'INPUT_GITHUB-TOKEN': 't',
        'INPUT_BASE-BRANCH': 'main',
        ...overrides,
      },
    }
  }

  it('posts pending then the verdict', async () => {
    const { fetchImpl, calls } = fakeGitHub(routes())
    const { env: e, output } = env()
    const lines = []
    assert.equal(await run(e, { fetchImpl, log: (line) => lines.push(line) }), 0)
    const statuses = calls.filter((call) => call.method === 'POST').map((call) => call.body.state)
    assert.deepEqual(statuses, ['pending', 'success'])
    assert.equal(calls.find((call) => call.method === 'POST')?.body.context, 'soc2/merge-gate')
    assert.match(readFileSync(output, 'utf8'), /result=success/)
  })

  it('publishes failure but keeps the job green for a policy failure', async () => {
    const { fetchImpl, calls } = fakeGitHub(routes({ [`GET /compare/${BASE}...${HEAD}`]: { merge_base_commit: { sha: 'd'.repeat(40) } } }))
    const { env: e, output } = env()
    const lines = []
    assert.equal(await run(e, { fetchImpl, log: (line) => lines.push(line) }), 0)
    assert.equal(calls.at(-1)?.body.state, 'failure')
    assert.ok(lines.some((line) => line.startsWith('::error::#7')))
    assert.match(readFileSync(output, 'utf8'), /result=failure/)
  })

  it('leaves the status pending on a transient API failure', async () => {
    const { fetchImpl, calls } = fakeGitHub(routes({ 'GET /actions/runs': { status: 503, text: 'unavailable' } }))
    const { env: e, output } = env()
    assert.equal(await run(e, { fetchImpl, log: () => {} }), 1)
    assert.deepEqual(calls.filter((call) => call.method === 'POST').map((call) => call.body.state), ['pending'])
    assert.match(readFileSync(output, 'utf8'), /result=pending/)
  })

  it('publishes failure on an unexpected error', async () => {
    const { fetchImpl, calls } = fakeGitHub(routes({ 'GET /actions/runs': { status: 422, text: 'nope' } }))
    const { env: e } = env()
    assert.equal(await run(e, { fetchImpl, log: () => {} }), 1)
    assert.equal(calls.at(-1)?.body.state, 'failure')
  })

  it('reports when even the failure status cannot be posted', async () => {
    const { fetchImpl } = fakeGitHub(routes({ 'GET /actions/runs': { status: 422, text: 'nope' }, [`POST /statuses/${HEAD}`]: (/** @type {string} */ _p, /** @type {any} */ b) => (b.state === 'failure' ? { status: 422, text: 'x' } : {}) }))
    const lines = []
    assert.equal(await run(env().env, { fetchImpl, log: (line) => lines.push(line) }), 1)
    assert.ok(lines.some((line) => line.includes('Could not post failure status')))
  })

  it('skips closed pull requests and empty target lists', async () => {
    const closed = fakeGitHub(routes({ 'GET /pulls/7': { state: 'closed', head: { sha: HEAD } } }))
    const lines = []
    assert.equal(await run(env().env, { fetchImpl: closed.fetchImpl, log: (line) => lines.push(line) }), 0)
    assert.ok(lines.some((line) => line.includes('closed')))

    const none = fakeGitHub(routes())
    const { env: e, output } = env({ GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: '/nonexistent' })
    assert.equal(await run(e, { fetchImpl: none.fetchImpl, log: () => {} }), 0)
    assert.match(readFileSync(output, 'utf8'), /result=skipped/)
  })

  it('rejects bad inputs and a mismatched repository', async () => {
    const { fetchImpl } = fakeGitHub(routes())
    assert.equal(await run(env({ 'INPUT_PR-NUMBER': 'abc' }).env, { fetchImpl, log: () => {} }), 1)
    assert.equal(await run(env({ 'INPUT_BASE-BRANCH': '' }).env, { fetchImpl, log: () => {} }), 1)
    assert.equal(await run(env({ 'INPUT_POLICY-PATH': '../x.json' }).env, { fetchImpl, log: () => {} }), 1)
    assert.equal(await run(env({ 'INPUT_REQUIRE-UP-TO-DATE': 'maybe' }).env, { fetchImpl, log: () => {} }), 1)
    assert.equal(await run(env({ GITHUB_REPOSITORY: 'bad repo' }).env, { fetchImpl, log: () => {} }), 1)
    const wrong = fakeGitHub(routes({ 'GET ': { full_name: 'other/repo' } }))
    assert.equal(await run(env().env, { fetchImpl: wrong.fetchImpl, log: () => {} }), 1)
  })
})

describe('GitHub client', () => {
  it('classifies transient errors and validates arguments', async () => {
    assert.equal(new GitHubError('x', 0).transient, true)
    assert.equal(new GitHubError('x', 429).transient, true)
    assert.equal(new GitHubError('API rate limit exceeded', 403).transient, true)
    assert.equal(new GitHubError('forbidden', 403).transient, false)
    assert.throws(() => new GitHub({ repository: REPO, token: '' }), /token/)
    const failing = new GitHub({ repository: REPO, token: 't', fetchImpl: async () => { throw new Error('offline') } })
    await assert.rejects(failing.get('x'), (error) => error instanceof GitHubError && error.transient)
    const { api } = fakeGitHub({ 'GET /list': { items: 'nope' }, 'GET /many': () => Array.from({ length: 100 }, () => ({})) })
    await assert.rejects(api.pages('list', 'items'), /Unexpected response shape/)
    await assert.rejects(api.pages('many', null, 200), /more than 200/)
    assert.throws(() => api.postStatus({ sha: 'x', context: 'c', state: 'success', description: '' }), /Invalid commit SHA/)
    const noContent = new GitHub({ repository: REPO, token: 't', fetchImpl: async () => ({ ok: true, status: 204, json: async () => ({}), text: async () => '' }) })
    assert.equal(await noContent.request('DELETE', '/x'), null)
  })
})
