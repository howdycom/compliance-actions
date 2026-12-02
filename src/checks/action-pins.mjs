/**
 * Every `uses:` must point at an immutable revision: a full commit SHA for
 * actions and reusable workflows, a sha256 digest for Docker images. Tags and
 * branches can be moved by whoever controls the upstream repository.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { errorMessage, input, listInput, neutralize, writeOutputs } from '../lib/action.mjs'
import { selected } from '../lib/glob.mjs'

const USES = /^\s*(?:-\s*)?uses:\s*(["']?)([^"'\s#,}]+)\1/
const INLINE_USES = /[{,]\s*uses:\s*(["']?)([^"'\s#,}]+)\1/g
const BLOCK_SCALAR = /^(\s*)(?:-\s*)?[A-Za-z0-9_-]+:\s*[|>][-+0-9]*\s*(?:#.*)?$/
const PINNED_REF = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-fA-F]{40}$/
const PINNED_IMAGE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/
const YAML = /\.ya?ml$/

/**
 * @param {string} reference the value after `uses:`
 * @param {string[]} allow owner/repo patterns that may use any ref
 * @returns {boolean}
 */
export function isPinned(reference, allow = []) {
  // Same repository: ./ and ../ paths, and $/ (the running commit).
  if (reference.startsWith('./') || reference.startsWith('../') || reference.startsWith('$/')) return true
  if (PINNED_IMAGE.test(reference)) return true
  if (PINNED_REF.test(reference)) return true
  if (reference.startsWith('docker://')) return false
  const name = reference.split('@')[0].split('/').slice(0, 2).join('/')
  return allow.length > 0 && selected(name, allow)
}

/**
 * @param {string} text
 * @param {string[]} allow
 * @returns {Array<{ line: number, reference: string }>}
 */
export function unpinned(text, allow = []) {
  const found = []
  /** @type {number | null} indent of a block scalar (run: |) whose body is being skipped */
  let blockIndent = null
  text.split(/\r?\n/).forEach((line, index) => {
    const indent = line.length - line.trimStart().length
    if (blockIndent !== null) {
      if (line.trim() === '' || indent > blockIndent) return
      blockIndent = null
    }
    const block = BLOCK_SCALAR.exec(line)
    if (block) {
      // Column of the key, so a "- run: |" list item's body is skipped too.
      blockIndent = line.indexOf(line.trimStart().replace(/^-\s*/, ''))
      return
    }
    const references = []
    const match = USES.exec(line)
    if (match) references.push(match[2])
    for (const inline of line.matchAll(INLINE_USES)) references.push(inline[2])
    for (const reference of references) if (!isPinned(reference, allow)) found.push({ line: index + 1, reference })
  })
  return found
}

/**
 * @param {string} directory
 * @returns {string[]}
 */
function yamlFiles(directory) {
  let entries
  try {
    entries = readdirSync(directory)
  } catch {
    return []
  }
  return entries.flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return yamlFiles(path)
    return YAML.test(name) ? [path] : []
  })
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ log?: (line: string) => void, cwd?: string }} [deps]
 * @returns {number}
 */
export function run(env, deps = {}) {
  const log = deps.log ?? ((line) => console.log(line))
  const cwd = deps.cwd ?? process.cwd()
  try {
    const directories = listInput(env, 'paths', ['.github/workflows', '.github/actions'])
    const allow = listInput(env, 'allow')
    const files = directories.flatMap((directory) => yamlFiles(join(cwd, directory)))
    if (input(env, 'include-root-action', 'true') === 'true') {
      for (const name of ['action.yml', 'action.yaml']) {
        try {
          if (statSync(join(cwd, name)).isFile()) files.push(join(cwd, name))
        } catch {
          // no root action
        }
      }
    }
    let problems = 0
    for (const file of files.sort()) {
      for (const { line, reference } of unpinned(readFileSync(file, 'utf8'), allow)) {
        problems += 1
        const path = relative(cwd, file)
        log(`::error file=${neutralize(path)},line=${line}::${neutralize(reference)} is not pinned to a full commit SHA (or image digest).`)
      }
    }
    writeOutputs(env.GITHUB_OUTPUT, { unpinned: String(problems) })
    log(problems ? `${problems} unpinned reference(s) in ${files.length} file(s).` : `All references in ${files.length} file(s) are pinned.`)
    return problems ? 1 : 0
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }
}
