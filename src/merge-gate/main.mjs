/**
 * Entry point for the merge-gate action. Picks the pull requests the event
 * concerns, evaluates each, and publishes one commit status per head commit.
 */

import { readFileSync } from 'node:fs'

import { booleanInput, errorMessage, input, neutralize, writeOutputs } from '../lib/action.mjs'
import { GitHub, GitHubError } from '../lib/github.mjs'
import { evaluate } from './evaluate.mjs'

const MAX_TARGETS = 100
const PENDING_DESCRIPTION = 'Re-checking required CI evidence for this commit.'

/**
 * @param {string | undefined} path
 * @returns {any}
 */
function readEvent(path) {
  if (!path) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
}

/**
 * Pull requests this event concerns, from API data rather than the payload.
 *
 * @param {GitHub} api
 * @param {object} options
 * @param {string} options.eventName
 * @param {any} options.event
 * @param {string} options.baseBranch
 * @param {number | null} options.prNumber
 * @returns {Promise<number[]>}
 */
export async function selectTargets(api, { eventName, event, baseBranch, prNumber }) {
  if (prNumber !== null) return [prNumber]
  if (eventName === 'pull_request_target' || eventName === 'pull_request') {
    const number = event?.pull_request?.number
    return Number.isInteger(number) && event?.pull_request?.base?.ref === baseBranch ? [number] : []
  }
  /** @type {string | null} */
  let head = null
  if (eventName === 'workflow_run') {
    const sha = event?.workflow_run?.head_sha
    if (typeof sha !== 'string') return []
    head = sha
  } else if (!['push', 'schedule', 'workflow_dispatch'].includes(eventName)) {
    throw new Error(`Unsupported event: ${eventName}`)
  }
  const open = await api.pages(`pulls?state=open&base=${encodeURIComponent(baseBranch)}`, null, MAX_TARGETS * 3)
  const numbers = open.filter((pr) => head === null || pr.head?.sha === head).map((pr) => Number(pr.number))
  return numbers.slice(0, MAX_TARGETS)
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ fetchImpl?: typeof fetch, log?: (line: string) => void }} [deps]
 * @returns {Promise<number>} exit code
 */
export async function run(env, deps = {}) {
  const log = deps.log ?? ((line) => console.log(line))
  let api
  let options
  try {
    const rawPr = input(env, 'pr-number')
    if (rawPr && !/^[1-9]\d*$/.test(rawPr)) throw new Error('Input "pr-number" must be a pull request number.')
    const baseBranch = input(env, 'base-branch')
    if (!baseBranch) throw new Error('Input "base-branch" is required.')
    options = {
      baseBranch,
      policyPath: input(env, 'policy-path', '.github/compliance/merge-gate.json'),
      context: input(env, 'status-context', 'soc2/merge-gate'),
      requireUpToDate: booleanInput(env, 'require-up-to-date', true),
      prNumber: rawPr ? Number(rawPr) : null,
    }
    if (options.policyPath.startsWith('/') || options.policyPath.split('/').includes('..')) {
      throw new Error('Input "policy-path" must be a path inside the repository.')
    }
    api = new GitHub({
      repository: env.GITHUB_REPOSITORY ?? '',
      token: input(env, 'github-token'),
      apiUrl: env.GITHUB_API_URL,
      fetchImpl: deps.fetchImpl,
    })
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }

  const targetUrl =
    env.GITHUB_SERVER_URL && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : undefined

  let numbers
  try {
    const repo = await api.get('')
    if (repo?.full_name !== api.repository) throw new Error('Repository lookup returned a different repository.')
    numbers = await selectTargets(api, {
      eventName: env.GITHUB_EVENT_NAME ?? '',
      event: readEvent(env.GITHUB_EVENT_PATH),
      baseBranch: options.baseBranch,
      prNumber: options.prNumber,
    })
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }
  if (numbers.length === 0) {
    log('No open pull requests for this event.')
    writeOutputs(env.GITHUB_OUTPUT, { result: 'skipped' })
    return 0
  }

  let exitCode = 0
  /** @type {Set<string>} */
  const states = new Set()
  for (const number of numbers) {
    let head
    try {
      const pr = await api.get(`pulls/${number}`)
      head = pr.head?.sha
      if (pr.state !== 'open') {
        log(`#${number} is ${neutralize(pr.state)}; skipping.`)
        continue
      }
      // Invalidate any earlier success before anything can fail.
      await api.postStatus({ sha: head, context: options.context, state: 'pending', description: PENDING_DESCRIPTION, targetUrl })
      const verdict = await evaluate(api, { number, ...options, log })
      await api.postStatus({ sha: verdict.head, context: options.context, state: verdict.state, description: verdict.description, targetUrl })
      states.add(verdict.state)
      const line = `#${number} ${verdict.head.slice(0, 12)}: ${verdict.state} — ${neutralize(verdict.description)}`
      log(verdict.state === 'failure' ? `::error::${line}` : line)
    } catch (error) {
      const message = neutralize(errorMessage(error))
      if (error instanceof GitHubError && error.transient) {
        // A rate limit or outage is not a policy violation: leave it pending.
        log(`::warning::#${number}: transient GitHub API failure, status left pending: ${message}`)
        states.add('pending')
      } else {
        log(`::error::#${number}: ${message}`)
        states.add('failure')
        if (typeof head === 'string' && /^[0-9a-f]{40}$/.test(head)) {
          await api
            .postStatus({ sha: head, context: options.context, state: 'failure', description: 'Required evidence could not be verified; see the run log.', targetUrl })
            .catch((postError) => log(`::warning::Could not post failure status: ${neutralize(errorMessage(postError))}`))
        }
      }
      exitCode = 1
    }
  }
  const result = states.has('failure') ? 'failure' : states.has('pending') ? 'pending' : states.size ? 'success' : 'skipped'
  writeOutputs(env.GITHUB_OUTPUT, { result })
  return exitCode
}
