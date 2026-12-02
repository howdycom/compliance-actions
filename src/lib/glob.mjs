/**
 * The subset of GitHub's workflow path-filter syntax that these actions accept:
 * `*`, `**`, `**\/`, `?` and a leading `!` to exclude. Anything else (character
 * classes, braces, `+`, escapes) is rejected rather than guessed at, so a policy
 * can never silently match less than its author meant.
 */

/**
 * @param {string} value
 * @param {string} pattern
 * @returns {boolean}
 */
export function globMatches(value, pattern) {
  if (!pattern || /[[\]{}+\\]/.test(pattern)) {
    throw new Error(`Unsupported path pattern: ${JSON.stringify(pattern)}`)
  }
  let source = ''
  let position = 0
  while (position < pattern.length) {
    if (pattern.startsWith('**/', position)) {
      source += '(?:.*/)?'
      position += 3
    } else if (pattern.startsWith('**', position)) {
      source += '.*'
      position += 2
    } else if (pattern[position] === '*') {
      source += '[^/]*'
      position += 1
    } else if (pattern[position] === '?') {
      source += '[^/]'
      position += 1
    } else {
      source += pattern[position].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      position += 1
    }
  }
  return new RegExp(`^${source}$`).test(value)
}

/**
 * GitHub semantics: patterns apply in order and a later `!pattern` can
 * exclude what an earlier one included.
 *
 * @param {string} value
 * @param {string[]} patterns
 * @returns {boolean}
 */
export function selected(value, patterns) {
  let included = false
  for (const pattern of patterns) {
    const exclude = pattern.startsWith('!')
    if (globMatches(value, exclude ? pattern.slice(1) : pattern)) included = !exclude
  }
  return included
}
