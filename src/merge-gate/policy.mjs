/**
 * The merge-gate policy: which workflows, jobs and commit statuses must have
 * succeeded on a pull request's current commit, and which paths a pull request
 * may not change because they define those checks.
 *
 * The policy is always read from the protected base branch, never from the
 * pull request.
 */

import { globMatches, selected } from '../lib/glob.mjs'

export const DEFAULT_PROTECTED_PATHS = Object.freeze([
  '.github/workflows/**',
  '.github/actions/**',
  '.github/CODEOWNERS',
  'CODEOWNERS',
  'docs/CODEOWNERS',
])

const ENTRY_KEYS = new Set(['workflow', 'event', 'jobs', 'branches', 'branches-ignore', 'paths', 'paths-ignore', 'always'])
const POLICY_KEYS = new Set(['$schema', 'description', 'required', 'required-statuses', 'protected-paths', 'notes'])
const EVENTS = new Set(['pull_request', 'pull_request_target'])

/**
 * @typedef {object} RequiredWorkflow
 * @property {string} workflow repository path of the workflow file
 * @property {'pull_request' | 'pull_request_target'} event
 * @property {string[] | null} jobs exact job names (as shown in the Checks tab), or null for "every job"
 * @property {string[] | null} branches
 * @property {string[] | null} branchesIgnore
 * @property {string[] | null} paths
 * @property {string[] | null} pathsIgnore
 * @property {boolean} always required even when its filters would not select the pull request
 */

/**
 * @typedef {object} Policy
 * @property {RequiredWorkflow[]} required
 * @property {string[]} requiredStatuses
 * @property {string[]} protectedPaths
 */

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string[] | null}
 */
function stringList(value, label) {
  if (value === undefined) return null
  if (!Array.isArray(value) || value.length === 0 || !value.every((item) => typeof item === 'string' && item.length > 0)) {
    throw new Error(`${label} must be a non-empty list of strings.`)
  }
  return value
}

/**
 * Check every pattern parses, so a typo fails the policy instead of matching nothing.
 *
 * @param {string[] | null} patterns
 */
function assertPatterns(patterns) {
  for (const pattern of patterns ?? []) globMatches('', pattern.startsWith('!') ? pattern.slice(1) : pattern)
}

/**
 * Parse and validate a policy document.
 *
 * @param {string} text JSON
 * @param {string} policyPath the policy's own path, always protected
 * @returns {Policy}
 */
export function parsePolicy(text, policyPath) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`Policy ${policyPath} is not valid JSON.`)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`Policy ${policyPath} must be a JSON object.`)
  const unknown = Object.keys(data).filter((key) => !POLICY_KEYS.has(key))
  if (unknown.length) throw new Error(`Policy has unknown keys: ${unknown.join(', ')}`)
  if (!Array.isArray(data.required)) throw new Error('Policy "required" must be a list.')

  const seen = new Set()
  /** @type {RequiredWorkflow[]} */
  const required = data.required.map((entry, index) => {
    const label = `required[${index}]`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${label} must be an object.`)
    const extra = Object.keys(entry).filter((key) => !ENTRY_KEYS.has(key))
    if (extra.length) throw new Error(`${label} has unknown keys: ${extra.join(', ')}`)
    if (typeof entry.workflow !== 'string' || !/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(entry.workflow)) {
      throw new Error(`${label}.workflow must be a path like .github/workflows/ci.yml.`)
    }
    const event = entry.event ?? 'pull_request'
    if (!EVENTS.has(event)) throw new Error(`${label}.event must be pull_request or pull_request_target.`)
    const key = `${entry.workflow}#${event}`
    if (seen.has(key)) throw new Error(`${label} repeats ${entry.workflow} (${event}).`)
    seen.add(key)
    if (entry.always !== undefined && typeof entry.always !== 'boolean') throw new Error(`${label}.always must be true or false.`)
    const parsed = {
      workflow: entry.workflow,
      event,
      jobs: stringList(entry.jobs, `${label}.jobs`),
      branches: stringList(entry.branches, `${label}.branches`),
      branchesIgnore: stringList(entry['branches-ignore'], `${label}.branches-ignore`),
      paths: stringList(entry.paths, `${label}.paths`),
      pathsIgnore: stringList(entry['paths-ignore'], `${label}.paths-ignore`),
      always: entry.always ?? false,
    }
    for (const patterns of [parsed.branches, parsed.branchesIgnore, parsed.paths, parsed.pathsIgnore]) assertPatterns(patterns)
    return parsed
  })
  if (required.length === 0) throw new Error('Policy "required" must list at least one workflow.')

  const requiredStatuses = stringList(data['required-statuses'], 'required-statuses') ?? []
  const protectedPaths = stringList(data['protected-paths'], 'protected-paths') ?? [...DEFAULT_PROTECTED_PATHS]
  assertPatterns(protectedPaths)
  return { required, requiredStatuses, protectedPaths: [...new Set([...protectedPaths, policyPath])] }
}

/**
 * Whether a required workflow's filters select this pull request, using the
 * same rules GitHub applies to its `on.pull_request` block.
 *
 * @param {RequiredWorkflow} entry
 * @param {string} baseRef
 * @param {string[]} files
 * @returns {boolean}
 */
export function applies(entry, baseRef, files) {
  if (entry.always) return true
  if (entry.branches && !selected(baseRef, entry.branches)) return false
  if (entry.branchesIgnore && selected(baseRef, entry.branchesIgnore)) return false
  if (entry.paths && !files.some((file) => selected(file, entry.paths ?? []))) return false
  if (entry.pathsIgnore && files.every((file) => selected(file, entry.pathsIgnore ?? []))) return false
  return true
}

/**
 * @param {Policy} policy
 * @param {string[]} files
 * @returns {string[]} changed files that define the checks themselves
 */
export function protectedChanges(policy, files) {
  return files.filter((file) => selected(file, policy.protectedPaths))
}
