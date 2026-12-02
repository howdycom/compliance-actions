/**
 * Reject generated Terraform artifacts (state, plans, crash logs, variable
 * files), including ones force-added past .gitignore. On pull requests also
 * reject one that was added and later deleted: a history-preserving merge
 * would keep that blob reachable.
 */

import { execFileSync } from 'node:child_process'

import { errorMessage, listInput, neutralize, writeOutputs } from '../lib/action.mjs'
import { selected } from '../lib/glob.mjs'

export const DEFAULT_FORBIDDEN = Object.freeze([
  '**/tfplan',
  '**/tfplan.*',
  '**/*.tfplan',
  '**/*.tfplan.*',
  '**/.terraform.tfstate.lock.info',
  '**/*.tfstate',
  '**/*.tfstate.*',
  '**/crash.log',
  '**/crash.*.log',
  '**/*.tfvars',
  '**/*.tfvars.json',
  '**/.terraform/**',
])

/**
 * @param {string} path
 * @param {string[]} forbidden
 * @param {string[]} allow exact paths that are deliberately tracked
 * @returns {boolean}
 */
export function isForbidden(path, forbidden, allow) {
  return !allow.includes(path) && selected(path, forbidden)
}

/**
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string}
 */
function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ log?: (line: string) => void, cwd?: string, gitImpl?: (args: string[], cwd: string) => string }} [deps]
 * @returns {number}
 */
export function run(env, deps = {}) {
  const log = deps.log ?? ((line) => console.log(line))
  const cwd = deps.cwd ?? process.cwd()
  const runGit = deps.gitImpl ?? git
  try {
    const forbidden = [...DEFAULT_FORBIDDEN, ...listInput(env, 'extra-patterns')]
    const allow = listInput(env, 'allow')
    const found = new Set()
    for (const path of runGit(['ls-files', '-z'], cwd).split('\0')) {
      if (path && isForbidden(path, forbidden, allow)) found.add(path)
    }
    const baseRef = env.GITHUB_BASE_REF
    if (baseRef) {
      if (runGit(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true') {
        throw new Error('Needs full history (actions/checkout with fetch-depth: 0): a shallow clone hides add-then-delete commits.')
      }
      const base = `origin/${baseRef}`
      try {
        runGit(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], cwd)
      } catch {
        runGit(['fetch', '--no-tags', 'origin', baseRef], cwd)
      }
      const added = runGit(['log', '-z', '--no-renames', '--diff-filter=A', '--name-only', '--pretty=format:', `${base}..HEAD`], cwd)
      for (const path of added.split('\0')) {
        const clean = path.replace(/^\n+/, '')
        if (clean && isForbidden(clean, forbidden, allow)) found.add(clean)
      }
    }
    for (const path of [...found].sort()) log(`::error::Generated Terraform artifact must not be committed: ${neutralize(path)}`)
    writeOutputs(env.GITHUB_OUTPUT, { found: String(found.size) })
    if (!found.size) log('No generated Terraform artifacts found.')
    return found.size ? 1 : 0
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }
}
