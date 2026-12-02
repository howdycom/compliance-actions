/**
 * Write or verify `manifest.json` for an evidence folder: one SHA-256 per
 * file, the commit it describes, and whether every required record is there.
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import { errorMessage, input, listInput, neutralize, writeOutputs } from '../lib/action.mjs'

export const MANIFEST = 'manifest.json'

/**
 * @param {string} directory
 * @returns {string[]} relative POSIX paths, manifest excluded
 */
export function listFiles(directory) {
  /** @param {string} dir @returns {string[]} */
  const walk = (dir) =>
    readdirSync(dir)
      .sort()
      .flatMap((name) => {
        const path = join(dir, name)
        return statSync(path).isDirectory() ? walk(path) : [path]
      })
  return walk(directory)
    .map((path) => relative(directory, path).split(sep).join('/'))
    .filter((path) => path !== MANIFEST)
}

/**
 * @param {string} directory
 * @param {object} meta
 * @param {string} meta.commit
 * @param {string[]} meta.required
 * @param {string} meta.generatedAt
 */
export function buildManifest(directory, { commit, required, generatedAt }) {
  const files = listFiles(directory).map((path) => {
    const bytes = readFileSync(join(directory, path))
    return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  })
  const present = new Set(files.map((file) => file.path))
  const missing = required.filter((path) => !present.has(path))
  return { commit, generatedAt, complete: missing.length === 0, missing, files }
}

/**
 * @param {string} directory
 * @param {string[]} required
 * @returns {string[]} problems
 */
export function verifyManifest(directory, required) {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(directory, MANIFEST), 'utf8'))
  } catch {
    return [`${MANIFEST} is missing or not JSON.`]
  }
  const problems = []
  if (manifest.complete !== true) problems.push('manifest says the evidence is incomplete.')
  if (!/^[0-9a-f]{40}$/.test(String(manifest.commit))) problems.push('manifest has no commit SHA.')
  const listed = new Map((manifest.files ?? []).map((file) => [file.path, file]))
  const actual = listFiles(directory)
  for (const path of actual) {
    const entry = listed.get(path)
    if (!entry) {
      problems.push(`${path} is not in the manifest.`)
      continue
    }
    const digest = createHash('sha256').update(readFileSync(join(directory, path))).digest('hex')
    if (digest !== entry.sha256) problems.push(`${path} does not match its recorded SHA-256.`)
  }
  for (const path of listed.keys()) if (!actual.includes(path)) problems.push(`${path} is listed but missing.`)
  for (const path of required) if (!actual.includes(path)) problems.push(`required record ${path} is missing.`)
  return problems
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ log?: (line: string) => void, cwd?: string, now?: () => Date }} [deps]
 * @returns {number}
 */
export function run(env, deps = {}) {
  const log = deps.log ?? ((line) => console.log(line))
  const cwd = deps.cwd ?? process.cwd()
  try {
    const directory = input(env, 'directory')
    if (!directory) throw new Error('Input "directory" is required.')
    const root = join(cwd, directory)
    const required = listInput(env, 'required-files')
    const mode = input(env, 'mode', 'write')
    if (mode === 'write') {
      const commit = input(env, 'commit', env.GITHUB_SHA ?? '')
      if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('A full commit SHA is required (input "commit" or GITHUB_SHA).')
      const manifest = buildManifest(root, { commit, required, generatedAt: (deps.now ?? (() => new Date()))().toISOString() })
      writeFileSync(join(root, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
      writeOutputs(env.GITHUB_OUTPUT, { complete: String(manifest.complete), files: String(manifest.files.length) })
      if (!manifest.complete) {
        log(`::error::Evidence is missing required records: ${neutralize(manifest.missing.join(', '))}`)
        return 1
      }
      log(`Wrote ${MANIFEST} for ${manifest.files.length} file(s).`)
      return 0
    }
    if (mode !== 'verify') throw new Error('Input "mode" must be write or verify.')
    const problems = verifyManifest(root, required)
    for (const problem of problems) log(`::error::${neutralize(problem)}`)
    writeOutputs(env.GITHUB_OUTPUT, { complete: String(problems.length === 0) })
    if (!problems.length) log('Evidence matches its manifest.')
    return problems.length ? 1 : 0
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }
}
