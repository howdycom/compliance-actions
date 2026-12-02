/**
 * Compare a package manager's audit report against a checked-in baseline:
 * severity floors that may only go down, and named advisory exceptions that
 * each carry an expiry date. An expired exception counts again.
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { errorMessage, input, neutralize, writeOutputs } from '../lib/action.mjs'

export const SEVERITIES = Object.freeze(['critical', 'high', 'moderate', 'low', 'info'])
const DATE = /^\d{4}-\d{2}-\d{2}$/
const COMMANDS = {
  npm: { prod: ['audit', '--omit=dev', '--json'], all: ['audit', '--json'] },
  pnpm: { prod: ['audit', '--prod', '--json'], all: ['audit', '--json'] },
}

/**
 * @typedef {Record<string, number>} Counts
 * @typedef {{ floors: Counts, allow: Map<string, string> }} Baseline
 */

/**
 * @param {string} text
 * @param {string} key optional entry under "packages"
 * @param {string} today YYYY-MM-DD
 * @param {(line: string) => void} log
 * @returns {Baseline}
 */
export function parseBaseline(text, key, today, log) {
  const data = JSON.parse(text)
  const raw = key ? data.packages?.[key] : (data.floors ?? data.vulnerabilities)
  if (!raw || typeof raw !== 'object') throw new Error(key ? `Baseline has no packages.${key} floors.` : 'Baseline needs a "floors" object.')
  /** @type {Counts} */
  const floors = {}
  for (const severity of SEVERITIES) {
    const value = raw[severity] ?? 0
    if (!Number.isInteger(value) || value < 0) throw new Error(`Baseline floor for ${severity} must be a whole number.`)
    floors[severity] = value
  }
  const allow = new Map()
  for (const [index, entry] of (data.allow ?? []).entries()) {
    if (typeof entry?.advisory !== 'string' || !entry.advisory) throw new Error(`allow[${index}] needs an advisory id.`)
    if (typeof entry.expires !== 'string' || !DATE.test(entry.expires)) throw new Error(`allow[${index}] needs expires: YYYY-MM-DD.`)
    if (entry.expires < today) {
      log(`::warning::Exception for ${neutralize(entry.advisory)} expired on ${entry.expires}; it counts again.`)
      continue
    }
    allow.set(entry.advisory, entry.expires)
  }
  return { floors, allow }
}

/**
 * @param {any} via
 * @returns {string}
 */
function advisoryId(via) {
  return String(via.github_advisory_id ?? via.url ?? via.source ?? via.id).split('/').pop() ?? ''
}

/**
 * Count findings by severity, skipping those whose every advisory is allowed.
 * npm 7+ reports per package (`vulnerabilities`); pnpm and npm 6 per advisory
 * (`advisories`). Floors are in the report's own unit.
 *
 * @param {any} report
 * @param {Map<string, string>} allow
 * @param {'auto' | 'summary'} [countBy] `summary` uses the report's own
 *   metadata.vulnerabilities totals (per finding path), ignoring exceptions
 * @returns {{ counts: Counts, allowed: string[] }}
 */
export function countFindings(report, allow, countBy = 'auto') {
  if (!report || typeof report !== 'object') throw new Error('Audit output is not a JSON object.')
  if (report.error) throw new Error(`Audit failed: ${neutralize(report.error.summary ?? report.error.code ?? 'unknown error')}`)
  /** @type {Counts} */
  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]))
  const allowed = []
  if (countBy === 'summary') {
    if (!report.metadata?.vulnerabilities) throw new Error('Audit output has no metadata.vulnerabilities totals.')
    for (const severity of SEVERITIES) counts[severity] = Number(report.metadata.vulnerabilities[severity] ?? 0)
    return { counts, allowed }
  }
  if (report.vulnerabilities && typeof report.vulnerabilities === 'object' && !('critical' in report.vulnerabilities)) {
    const map = report.vulnerabilities
    /** @param {string} name @param {Set<string>} seen @returns {Set<string>} */
    const advisoriesOf = (name, seen = new Set()) => {
      const found = new Set()
      if (seen.has(name)) return found
      seen.add(name)
      for (const via of map[name]?.via ?? []) {
        if (typeof via === 'string') for (const id of advisoriesOf(via, seen)) found.add(id)
        else found.add(advisoryId(via))
      }
      return found
    }
    for (const [name, vulnerability] of Object.entries(map)) {
      const ids = [...advisoriesOf(name)]
      if (ids.length && ids.every((id) => allow.has(id))) {
        allowed.push(`${name} (${ids.join(', ')})`)
        continue
      }
      counts[vulnerability.severity] = (counts[vulnerability.severity] ?? 0) + 1
    }
    return { counts, allowed }
  }
  if (report.advisories && typeof report.advisories === 'object') {
    for (const advisory of Object.values(report.advisories)) {
      const id = advisoryId(advisory)
      if (allow.has(id)) {
        allowed.push(`${advisory.module_name ?? 'package'} (${id})`)
        continue
      }
      counts[advisory.severity] = (counts[advisory.severity] ?? 0) + 1
    }
    return { counts, allowed }
  }
  if (report.metadata?.vulnerabilities) {
    for (const severity of SEVERITIES) counts[severity] = Number(report.metadata.vulnerabilities[severity] ?? 0)
    return { counts, allowed }
  }
  throw new Error('Audit output has no vulnerabilities or advisories section.')
}

/**
 * @param {Counts} counts
 * @param {Counts} floors
 * @returns {string[]} severities above their floor
 */
export function regressions(counts, floors) {
  return SEVERITIES.filter((severity) => (counts[severity] ?? 0) > floors[severity])
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ log?: (line: string) => void, cwd?: string, spawnImpl?: typeof spawnSync, today?: string }} [deps]
 * @returns {number}
 */
export function run(env, deps = {}) {
  const log = deps.log ?? ((line) => console.log(line))
  const cwd = deps.cwd ?? process.cwd()
  const today = deps.today ?? new Date().toISOString().slice(0, 10)
  try {
    const baselinePath = input(env, 'baseline-file')
    if (!baselinePath) throw new Error('Input "baseline-file" is required.')
    const baseline = parseBaseline(readFileSync(join(cwd, baselinePath), 'utf8'), input(env, 'baseline-key'), today, log)

    let text
    const reportFile = input(env, 'report-file')
    if (reportFile) {
      text = readFileSync(join(cwd, reportFile), 'utf8')
    } else {
      const manager = input(env, 'package-manager', 'npm')
      const scope = input(env, 'scope', 'prod')
      const args = COMMANDS[/** @type {'npm' | 'pnpm'} */ (manager)]?.[/** @type {'prod' | 'all'} */ (scope)]
      if (!args) throw new Error('Inputs: package-manager must be npm or pnpm, scope must be prod or all.')
      const directory = join(cwd, input(env, 'working-directory', '.'))
      // Audit commands exit non-zero when they find anything; the comparison decides.
      const result = (deps.spawnImpl ?? spawnSync)(manager, args, { cwd: directory, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      text = String(result.stdout ?? '')
    }
    let report
    try {
      report = JSON.parse(text)
    } catch {
      throw new Error('Audit did not return JSON.')
    }
    const countBy = input(env, 'count-by', 'auto')
    if (countBy !== 'auto' && countBy !== 'summary') throw new Error('Input "count-by" must be auto or summary.')
    if (countBy === 'summary' && baseline.allow.size) log('::warning::count-by: summary ignores "allow" exceptions.')
    const { counts, allowed } = countFindings(report, baseline.allow, countBy)
    const regressed = regressions(counts, baseline.floors)

    const lines = ['| Severity | Found | Floor | |', '| --- | ---: | ---: | --- |']
    for (const severity of SEVERITIES) {
      lines.push(`| ${severity} | ${counts[severity]} | ${baseline.floors[severity]} | ${regressed.includes(severity) ? 'REGRESSED' : 'ok'} |`)
    }
    if (allowed.length) lines.push('', `Allowed by an unexpired exception: ${allowed.join('; ')}`)
    const summary = lines.join('\n')
    log(summary)
    if (env.GITHUB_STEP_SUMMARY) writeFileSync(env.GITHUB_STEP_SUMMARY, `## Dependency audit\n\n${summary}\n`, { flag: 'a' })

    const evidence = input(env, 'evidence-directory')
    if (evidence) {
      mkdirSync(join(cwd, evidence), { recursive: true })
      writeFileSync(join(cwd, evidence, 'audit.json'), text)
      writeFileSync(join(cwd, evidence, 'report.md'), `${summary}\n`)
    }
    writeOutputs(env.GITHUB_OUTPUT, { regressed: regressed.join(','), counts: JSON.stringify(counts) })
    if (regressed.length) {
      log(`::error::Dependency audit regressed above its baseline: ${regressed.join(', ')}`)
      return 1
    }
    return 0
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }
}
