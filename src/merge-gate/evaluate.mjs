/**
 * Decide whether one pull request revision has the evidence the policy asks
 * for. Reads the GitHub API only: no pull request code is checked out or run.
 *
 * A missing, skipped, cancelled, stale or failed required run never counts as
 * success.
 */

import { applies, parsePolicy, protectedChanges } from './policy.mjs'

const SHA = /^[0-9a-f]{40}$/
const MAX_LISTED = 8
const PASSING_JOB_CONCLUSIONS = new Set(['success', 'skipped', 'neutral'])

/** A policy or evidence problem: publish failure. */
export class GateFailure extends Error {}

/** Evidence is not complete yet: leave the status pending for a later event. */
export class GatePending extends Error {}

/**
 * @typedef {object} Target
 * @property {number} number
 * @property {string} head
 */

/**
 * @typedef {object} Verdict
 * @property {'success' | 'pending' | 'failure'} state
 * @property {string} description
 * @property {string[]} details
 */

/**
 * @param {string[]} items
 * @returns {string}
 */
function list(items) {
  const shown = items.slice(0, MAX_LISTED).join(', ')
  return items.length > MAX_LISTED ? `${shown} and ${items.length - MAX_LISTED} more` : shown
}

/**
 * @param {import('../lib/github.mjs').GitHub} api
 * @param {string} ref
 * @returns {Promise<string>}
 */
export async function branchSha(api, ref) {
  const sha = (await api.get(`git/ref/heads/${encodeURIComponent(ref)}`))?.object?.sha
  if (typeof sha !== 'string' || !SHA.test(sha)) throw new Error(`Could not resolve branch ${ref}.`)
  return sha
}

/**
 * Read the policy file as it exists on the trusted base commit.
 *
 * @param {import('../lib/github.mjs').GitHub} api
 * @param {string} policyPath
 * @param {string} baseSha
 */
export async function loadPolicy(api, policyPath, baseSha) {
  let file
  try {
    file = await api.get(`contents/${policyPath.split('/').map(encodeURIComponent).join('/')}?ref=${baseSha}`)
  } catch (error) {
    if (/** @type {{ status?: number }} */ (error).status === 404) {
      throw new GateFailure(`Policy ${policyPath} does not exist on the base branch.`)
    }
    throw error
  }
  if (file?.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') {
    throw new GateFailure(`Policy ${policyPath} is not a readable file.`)
  }
  try {
    return parsePolicy(Buffer.from(file.content, 'base64').toString('utf8'), policyPath)
  } catch (error) {
    throw new GateFailure(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Files that differ between two commits, from their immutable trees. A pull
 * request's own file list can be truncated; trees cannot be edited.
 *
 * @param {import('../lib/github.mjs').GitHub} api
 * @param {string} base
 * @param {string} head
 * @returns {Promise<string[]>}
 */
export async function changedFiles(api, base, head) {
  const trees = []
  for (const sha of [base, head]) {
    const data = await api.get(`git/trees/${sha}?recursive=1`)
    if (data.truncated) throw new GateFailure('The repository tree is too large to diff; the gate cannot decide which checks apply.')
    trees.push(new Map(data.tree.filter((item) => item.type !== 'tree').map((item) => [item.path, `${item.mode}:${item.sha}`])))
  }
  const [before, after] = trees
  return [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).sort()
}

/**
 * Keep the newest attempt of each required workflow that ran for this exact
 * pull request revision.
 *
 * @param {any[]} runs
 * @param {object} pr
 * @param {number} pr.number
 * @param {string} pr.head
 * @param {string} pr.baseSha
 * @param {string} pr.headRepo
 * @returns {Map<string, any>} keyed by "path#event"
 */
export function latestRuns(runs, pr) {
  const latest = new Map()
  for (const run of runs) {
    if (run.head_sha !== pr.head) continue
    const associations = Array.isArray(run.pull_requests) ? run.pull_requests : []
    const associated = associations.length
      ? associations.some((item) => item.number === pr.number && item.base?.sha === pr.baseSha)
      : // GitHub omits the association for pull requests from forks.
        run.head_repository?.full_name === pr.headRepo && run.head_repository?.full_name !== run.repository?.full_name
    if (!associated) continue
    const key = `${String(run.path).split('@')[0]}#${run.event}`
    const previous = latest.get(key)
    if (!previous || run.id > previous.id || (run.id === previous.id && run.run_attempt > previous.run_attempt)) {
      latest.set(key, run)
    }
  }
  return latest
}

/**
 * @param {any[]} jobs every job of one run, all attempts
 * @param {string[] | null} names
 * @returns {string[]} problems
 */
export function jobProblems(jobs, names) {
  const attempt = Math.max(0, ...jobs.map((job) => job.run_attempt ?? 1))
  const current = jobs.filter((job) => (job.run_attempt ?? 1) === attempt)
  if (names === null) {
    const bad = current.filter((job) => !PASSING_JOB_CONCLUSIONS.has(job.conclusion)).map((job) => `${job.name} (${job.conclusion})`)
    if (!current.some((job) => job.conclusion === 'success')) bad.push('no job succeeded')
    return bad
  }
  return names.flatMap((name) => {
    const matches = current.filter((job) => job.name === name)
    if (matches.length === 0) return [`${name} (missing)`]
    if (matches.length > 1) return [`${name} (ambiguous)`]
    return matches[0].conclusion === 'success' ? [] : [`${name} (${matches[0].conclusion})`]
  })
}

/**
 * Evaluate one pull request revision.
 *
 * @param {import('../lib/github.mjs').GitHub} api
 * @param {object} options
 * @param {number} options.number
 * @param {string} options.baseBranch
 * @param {string} options.policyPath
 * @param {boolean} options.requireUpToDate
 * @param {(line: string) => void} options.log
 * @returns {Promise<Verdict & { head: string }>}
 */
export async function evaluate(api, { number, baseBranch, policyPath, requireUpToDate, log }) {
  const pr = await api.get(`pulls/${number}`)
  const head = pr.head?.sha
  if (typeof head !== 'string' || !SHA.test(head)) throw new Error(`Pull request #${number} has no head commit.`)
  if (pr.base?.ref !== baseBranch || pr.base?.repo?.full_name !== api.repository) {
    return { state: 'failure', description: `Pull request #${number} does not target ${baseBranch} in this repository.`, details: [], head }
  }
  const verdict = await evaluateRevision(api, {
    number,
    head,
    headRepo: pr.head?.repo?.full_name ?? '',
    baseBranch,
    policyPath,
    requireUpToDate,
    log,
  }).catch((error) => {
    if (error instanceof GateFailure) return { state: /** @type {const} */ ('failure'), description: error.message, details: [] }
    if (error instanceof GatePending) return { state: /** @type {const} */ ('pending'), description: error.message, details: [] }
    throw error
  })
  return { ...verdict, head }
}

/**
 * @param {import('../lib/github.mjs').GitHub} api
 * @param {object} pr
 * @param {number} pr.number
 * @param {string} pr.head
 * @param {string} pr.headRepo
 * @param {string} pr.baseBranch
 * @param {string} pr.policyPath
 * @param {boolean} pr.requireUpToDate
 * @param {(line: string) => void} pr.log
 * @returns {Promise<Verdict>}
 */
async function evaluateRevision(api, pr) {
  const baseSha = await branchSha(api, pr.baseBranch)
  const comparison = await api.get(`compare/${baseSha}...${pr.head}`)
  const mergeBase = comparison?.merge_base_commit?.sha
  if (typeof mergeBase !== 'string' || !SHA.test(mergeBase)) throw new Error('Could not find the merge base.')
  if (pr.requireUpToDate && mergeBase !== baseSha) {
    throw new GateFailure(`Branch is behind ${pr.baseBranch}; update it to re-run the gate.`)
  }

  const policy = await loadPolicy(api, pr.policyPath, baseSha)
  const files = await changedFiles(api, mergeBase, pr.head)
  const frozen = protectedChanges(policy, files)
  if (frozen.length) {
    throw new GateFailure(`Changes check definitions; needs an approved policy change: ${list(frozen)}`)
  }

  const expected = policy.required.filter((entry) => applies(entry, pr.baseBranch, files))
  pr.log(`Required for #${pr.number}: ${expected.map((entry) => `${entry.workflow} (${entry.event})`).join(', ')}`)

  const runs = latestRuns(await api.pages(`actions/runs?head_sha=${pr.head}`, 'workflow_runs'), {
    number: pr.number,
    head: pr.head,
    baseSha,
    headRepo: pr.headRepo,
  })

  const pending = []
  const failed = []
  for (const entry of expected) {
    const run = runs.get(`${entry.workflow}#${entry.event}`)
    if (!run || run.status !== 'completed') pending.push(entry.workflow)
    else if (run.conclusion !== 'success') failed.push(`${entry.workflow} (${run.conclusion})`)
  }

  if (policy.requiredStatuses.length) {
    // Newest first, so the first match per context is the current one.
    const statuses = await api.pages(`commits/${pr.head}/statuses`, null)
    for (const context of policy.requiredStatuses) {
      const status = statuses.find((item) => item.context === context)
      if (!status || status.state === 'pending') pending.push(`status ${context}`)
      else if (status.state !== 'success') failed.push(`status ${context} (${status.state})`)
    }
  }

  if (failed.length) throw new GateFailure(`Required checks did not succeed: ${list(failed)}`)
  if (pending.length) throw new GatePending(`Waiting for: ${list(pending)}`)

  const jobFailures = []
  for (const entry of expected) {
    const run = runs.get(`${entry.workflow}#${entry.event}`)
    const jobs = await api.pages(`actions/runs/${run.id}/jobs?filter=all`, 'jobs')
    for (const problem of jobProblems(jobs, entry.jobs)) jobFailures.push(`${entry.workflow}: ${problem}`)
  }
  if (jobFailures.length) throw new GateFailure(`Required jobs are missing or did not succeed: ${list(jobFailures)}`)

  if ((await branchSha(api, pr.baseBranch)) !== baseSha) throw new GatePending(`${pr.baseBranch} moved during evaluation; re-checking.`)
  const current = await api.get(`pulls/${pr.number}`)
  if (current.head?.sha !== pr.head) throw new GatePending('The pull request was updated during evaluation.')

  return {
    state: 'success',
    description: `${expected.length} required workflow(s) and ${policy.requiredStatuses.length} status(es) verified for this commit.`,
    details: [],
  }
}
