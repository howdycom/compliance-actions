/**
 * Every control or evidence page must say who owns it and what state it is
 * in, as `**Field:** value` lines near the top.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { booleanInput, errorMessage, input, listInput, neutralize, writeOutputs } from '../lib/action.mjs'

/**
 * @param {string} field
 * @returns {RegExp}
 */
function fieldPattern(field) {
  return new RegExp(`^\\*\\*${field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\*\\*[ \\t]*(.*)$`, 'm')
}

/**
 * @param {string} text
 * @param {object} rules
 * @param {string[]} rules.fields
 * @param {string[]} rules.statusValues allowed values of the Status field (empty: any)
 * @param {string[]} rules.placeholders values that only warn (for example UNASSIGNED)
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkPage(text, { fields, statusValues, placeholders }) {
  const errors = []
  const warnings = []
  for (const field of fields) {
    const match = fieldPattern(field).exec(text)
    const value = match?.[1].trim() ?? ''
    if (!value) {
      errors.push(`missing **${field}:** line`)
      continue
    }
    if (field.toLowerCase() === 'status' && statusValues.length && !statusValues.some((allowed) => value.toLowerCase().startsWith(allowed.toLowerCase()))) {
      errors.push(`**${field}:** must start with one of: ${statusValues.join(' | ')}`)
    }
    if (placeholders.some((placeholder) => value.toUpperCase().startsWith(placeholder.toUpperCase()))) {
      warnings.push(`**${field}:** is still ${value}`)
    }
  }
  return { errors, warnings }
}

/**
 * @param {string} directory
 * @param {boolean} recursive
 * @returns {string[]}
 */
function markdownFiles(directory, recursive) {
  return readdirSync(directory)
    .sort()
    .flatMap((name) => {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) return recursive ? markdownFiles(path, true) : []
      return name.endsWith('.md') ? [path] : []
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
    const directory = input(env, 'directory')
    if (!directory) throw new Error('Input "directory" is required.')
    const rules = {
      fields: listInput(env, 'required-fields', ['Status', 'Owner']),
      statusValues: listInput(env, 'status-values', ['designed', 'operating', 'not started']),
      placeholders: listInput(env, 'placeholder-values', ['UNASSIGNED', 'TBD']),
    }
    const ignore = new Set(listInput(env, 'ignore', ['README.md']))
    const files = markdownFiles(join(cwd, directory), booleanInput(env, 'recursive', false)).filter((file) => !ignore.has(relative(join(cwd, directory), file)))
    if (!files.length) throw new Error(`No Markdown pages found in ${directory}.`)
    let errors = 0
    for (const file of files) {
      const path = neutralize(relative(cwd, file))
      const result = checkPage(readFileSync(file, 'utf8'), rules)
      for (const warning of result.warnings) log(`::warning file=${path}::${neutralize(warning)}`)
      for (const error of result.errors) log(`::error file=${path}::${neutralize(error)}`)
      errors += result.errors.length
    }
    writeOutputs(env.GITHUB_OUTPUT, { pages: String(files.length), errors: String(errors) })
    log(errors ? `${errors} problem(s) in ${files.length} page(s).` : `${files.length} page(s) have every required header.`)
    return errors ? 1 : 0
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }
}
