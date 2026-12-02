/**
 * Small helpers shared by every action: inputs, outputs, logging and the
 * workflow-command escaping that keeps untrusted text from becoming a command.
 */

import { appendFileSync } from 'node:fs'

/**
 * Read an action input. The runner keeps hyphens and upper-cases the name.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {string} [fallback]
 * @returns {string}
 */
export function input(env, name, fallback = '') {
  // Composite actions can only set underscore names, so accept both spellings.
  const value = env[`INPUT_${name.toUpperCase()}`] ?? env[`INPUT_${name.toUpperCase().replace(/-/g, '_')}`]
  return value === undefined || value.trim() === '' ? fallback : value.trim()
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {boolean} fallback
 * @returns {boolean}
 */
export function booleanInput(env, name, fallback) {
  const value = input(env, name, String(fallback)).toLowerCase()
  if (value === 'true') return true
  if (value === 'false') return false
  throw new Error(`Input "${name}" must be true or false, got "${value}".`)
}

/**
 * Comma- or newline-separated list input.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {string[]} [fallback]
 * @returns {string[]}
 */
export function listInput(env, name, fallback = []) {
  const raw = input(env, name)
  if (!raw) return fallback
  return raw
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * Neutralize text that came from a repository, pull request or API so it can
 * never be read as a workflow command (`::set-output::`, `::add-mask::`, ...).
 *
 * @param {unknown} text
 * @returns {string}
 */
export function neutralize(text) {
  return String(text).replace(/::/g, ': :').replace(/\r?\n/g, ' ')
}

/**
 * @param {string | undefined} file
 * @param {Record<string, string>} values
 */
export function writeOutputs(file, values) {
  if (!file) return
  appendFileSync(
    file,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
  )
}

/**
 * @param {unknown} error
 * @returns {string}
 */
export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}
