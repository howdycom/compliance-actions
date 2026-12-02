import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { booleanInput, input, listInput, neutralize } from '../src/lib/action.mjs'
import { globMatches, selected } from '../src/lib/glob.mjs'
import * as pins from '../src/checks/action-pins.mjs'
import * as audit from '../src/checks/dependency-audit.mjs'
import * as docs from '../src/checks/docs-headers.mjs'
import * as manifest from '../src/checks/evidence-manifest.mjs'
import * as slack from '../src/checks/slack-alert.mjs'
import * as terraform from '../src/checks/terraform-artifacts.mjs'

const SHA = 'a'.repeat(40)

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'ca-'))
  const output = join(dir, '.out')
  writeFileSync(output, '')
  return { dir, output }
}

/** @param {string} dir @param {Record<string, string>} files */
function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

function collect() {
  /** @type {string[]} */
  const lines = []
  return { lines, log: (/** @type {string} */ line) => lines.push(line) }
}

describe('helpers', () => {
  it('reads inputs in both spellings', () => {
    assert.equal(input({ 'INPUT_A-B': ' x ' }, 'a-b'), 'x')
    assert.equal(input({ INPUT_A_B: 'y' }, 'a-b'), 'y')
    assert.equal(input({}, 'a', 'd'), 'd')
    assert.equal(booleanInput({ INPUT_X: 'FALSE' }, 'x', true), false)
    assert.throws(() => booleanInput({ INPUT_X: 'no' }, 'x', true), /true or false/)
    assert.deepEqual(listInput({ INPUT_L: 'a, b\nc,,' }, 'l'), ['a', 'b', 'c'])
    assert.equal(neutralize('::set-output::x\ny'), ': :set-output: :x y')
  })

  it('matches globs', () => {
    assert.equal(globMatches('a/b.yml', 'a/?.yml'), true)
    assert.equal(globMatches('a/bb.yml', 'a/?.yml'), false)
    assert.equal(globMatches('x/y/z.ts', '**'), true)
    assert.equal(selected('a.md', ['*', '!*.md']), false)
    assert.throws(() => globMatches('a', ''), /Unsupported/)
  })
})

describe('action pin check', () => {
  it('classifies references', () => {
    assert.equal(pins.isPinned('./local'), true)
    assert.equal(pins.isPinned(`actions/checkout@${SHA}`), true)
    assert.equal(pins.isPinned(`org/repo/.github/workflows/x.yml@${SHA}`), true)
    assert.equal(pins.isPinned(`docker://alpine@sha256:${'b'.repeat(64)}`), true)
    assert.equal(pins.isPinned('docker://alpine:3'), false)
    assert.equal(pins.isPinned('actions/checkout@v4'), false)
    assert.equal(pins.isPinned('my-org/tool@main', ['my-org/*']), true)
    assert.equal(pins.isPinned('$/.github/actions/notify'), true)
    assert.equal(pins.isPinned('../shared'), true)
    assert.equal(pins.isPinned(`a/b@${'A'.repeat(40)}`), true)
  })

  it('skips run blocks and reads inline uses', () => {
    const text = [
      'steps:',
      '  - run: |',
      '      echo "uses: fake/ref@v1"',
      '',
      '      uses: also/fake@v2',
      '  - { name: x, uses: inline/bad@v3 }',
      `  - { uses: inline/good@${SHA} }`,
      '  - name: y',
      '    run: >-',
      '      uses: nope/x@v1',
      '    uses: real/bad@v4',
    ].join('\n')
    assert.deepEqual(pins.unpinned(text), [
      { line: 6, reference: 'inline/bad@v3' },
      { line: 11, reference: 'real/bad@v4' },
    ])
  })

  it('reports unpinned uses with file and line', () => {
    const { dir, output } = workspace()
    write(dir, {
      '.github/workflows/ci.yml': `jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n      - uses: "actions/setup-node@${SHA}" # v6\n  b:\n    uses: org/r/.github/workflows/x.yml@main\n`,
      '.github/actions/local/action.yml': `runs:\n  steps:\n    - uses: ./other\n`,
      'action.yml': `runs:\n  steps:\n    - uses: x/y@v1\n`,
      '.github/workflows/readme.txt': 'uses: x/y@v1',
    })
    const { lines, log } = collect()
    assert.equal(pins.run({ GITHUB_OUTPUT: output }, { cwd: dir, log }), 1)
    assert.equal(lines.filter((line) => line.startsWith('::error')).length, 3)
    assert.ok(lines.some((line) => line.includes('file=.github/workflows/ci.yml,line=4')))
    assert.match(readFileSync(output, 'utf8'), /unpinned=3/)
  })

  it('passes a clean tree and missing folders', () => {
    const { dir } = workspace()
    write(dir, { '.github/workflows/ci.yml': `steps:\n  - uses: a/b@${SHA}\n` })
    const { lines, log } = collect()
    assert.equal(pins.run({ 'INPUT_INCLUDE-ROOT-ACTION': 'false', INPUT_PATHS: '.github/workflows,missing' }, { cwd: dir, log }), 0)
    assert.match(lines.at(-1) ?? '', /All references in 1 file/)
    assert.equal(pins.run({ INPUT_ALLOW: '[' }, { cwd: dir, log }), 0)
  })

  it('reports a bad allow pattern', () => {
    const { dir } = workspace()
    write(dir, { '.github/workflows/ci.yml': `steps:\n  - uses: a/b@v1\n` })
    const { lines, log } = collect()
    assert.equal(pins.run({ INPUT_ALLOW: 'a/[b]' }, { cwd: dir, log }), 1)
    assert.match(lines.at(-1) ?? '', /Unsupported path pattern/)
  })
})

describe('terraform artifact guard', () => {
  /** @param {Record<string, string | Error>} answers keyed by first git arg */
  const fakeGit = (answers) => (/** @type {string[]} */ args) => {
    const answer = answers[args[0] === 'rev-parse' ? args[1] : args[0]]
    if (answer instanceof Error) throw answer
    return answer ?? ''
  }

  it('flags tracked artifacts except allowed paths', () => {
    const { output } = workspace()
    const { lines, log } = collect()
    const git = fakeGit({ 'ls-files': ['infra/terraform.tfvars', 'infra/x.tfstate', 'infra/.terraform/providers/p', 'src/a.ts', ''].join('\0') })
    assert.equal(terraform.run({ INPUT_ALLOW: 'infra/terraform.tfvars', GITHUB_OUTPUT: output }, { gitImpl: git, log }), 1)
    assert.deepEqual(
      lines.filter((line) => line.startsWith('::error')),
      ['::error::Generated Terraform artifact must not be committed: infra/.terraform/providers/p', '::error::Generated Terraform artifact must not be committed: infra/x.tfstate'],
    )
    assert.match(readFileSync(output, 'utf8'), /found=2/)
  })

  it('checks pull request history and fetches a missing base', () => {
    const { lines, log } = collect()
    /** @type {string[][]} */
    const seen = []
    const git = (/** @type {string[]} */ args) => {
      seen.push(args)
      if (args[0] === 'ls-files') return 'src/a.ts\0'
      if (args[1] === '--is-shallow-repository') return 'false\n'
      if (args[1] === '--verify') throw new Error('missing')
      if (args[0] === 'log') return '\0\nplan/tfplan\0'
      return ''
    }
    assert.equal(terraform.run({ GITHUB_BASE_REF: 'main', 'INPUT_EXTRA-PATTERNS': '**/*.pem' }, { gitImpl: git, log }), 1)
    assert.ok(seen.some((args) => args[0] === 'fetch'))
    assert.ok(lines.some((line) => line.includes('plan/tfplan')))
  })

  it('refuses a shallow clone and passes a clean tree', () => {
    const shallow = collect()
    assert.equal(terraform.run({ GITHUB_BASE_REF: 'main' }, { gitImpl: fakeGit({ 'ls-files': '', '--is-shallow-repository': 'true' }), log: shallow.log }), 1)
    assert.match(shallow.lines.at(-1) ?? '', /full history/)
    const clean = collect()
    assert.equal(terraform.run({ GITHUB_BASE_REF: 'main' }, { gitImpl: fakeGit({ 'ls-files': 'a.ts\0', '--is-shallow-repository': 'false', log: '' }), log: clean.log }), 0)
    assert.match(clean.lines.at(-1) ?? '', /No generated Terraform/)
  })
})

describe('docs check', () => {
  const rules = { fields: ['Status', 'Owner'], statusValues: ['designed', 'operating'], placeholders: ['UNASSIGNED'] }

  it('checks one page', () => {
    assert.deepEqual(docs.checkPage('**Status:** operating since May\n**Owner:** Security', rules), { errors: [], warnings: [] })
    assert.deepEqual(docs.checkPage('**Status:** draft\n**Owner:** UNASSIGNED', rules), {
      errors: ['**Status:** must start with one of: designed | operating'],
      warnings: ['**Owner:** is still UNASSIGNED'],
    })
    assert.deepEqual(docs.checkPage('**Owner:**   \n', rules).errors, ['missing **Status:** line', 'missing **Owner:** line'])
    assert.deepEqual(docs.checkPage('**Status:** anything\n**Owner:** x', { ...rules, statusValues: [] }).errors, [])
  })

  it('runs over a folder', () => {
    const { dir, output } = workspace()
    write(dir, {
      'controls/a.md': '**Status:** designed\n**Owner:** Platform',
      'controls/b.md': '# no headers',
      'controls/README.md': 'index',
      'controls/sub/c.md': '# nested, skipped',
      'controls/notes.txt': 'x',
    })
    const { lines, log } = collect()
    assert.equal(docs.run({ INPUT_DIRECTORY: 'controls', GITHUB_OUTPUT: output }, { cwd: dir, log }), 1)
    assert.equal(lines.filter((line) => line.startsWith('::error file=controls/b.md')).length, 2)
    assert.match(readFileSync(output, 'utf8'), /pages=2\nerrors=2/)
    const recursive = collect()
    assert.equal(docs.run({ INPUT_DIRECTORY: 'controls', INPUT_RECURSIVE: 'true', INPUT_IGNORE: 'README.md,b.md,sub/c.md' }, { cwd: dir, log: recursive.log }), 0)
    assert.match(recursive.lines.at(-1) ?? '', /1 page\(s\) have every required header/)
  })

  it('needs a folder with pages', () => {
    const { dir } = workspace()
    write(dir, { 'empty/x.txt': '' })
    const { lines, log } = collect()
    assert.equal(docs.run({}, { cwd: dir, log }), 1)
    assert.equal(docs.run({ INPUT_DIRECTORY: 'empty' }, { cwd: dir, log }), 1)
    assert.match(lines.at(-1) ?? '', /No Markdown pages/)
  })
})

describe('dependency audit', () => {
  const npmReport = {
    vulnerabilities: {
      lodash: { severity: 'high', via: [{ url: 'https://github.com/advisories/GHSA-aaaa' }] },
      wrapper: { severity: 'high', via: ['lodash'] },
      cyc: { severity: 'low', via: ['cyc', { source: 123 }] },
      other: { severity: 'moderate', via: [{ url: 'https://github.com/advisories/GHSA-bbbb' }] },
    },
  }

  it('parses baselines and expires exceptions', () => {
    const { lines, log } = collect()
    const baseline = audit.parseBaseline(
      JSON.stringify({ floors: { high: 1 }, allow: [{ advisory: 'GHSA-aaaa', expires: '2027-01-01' }, { advisory: 'GHSA-old', expires: '2020-01-01' }] }),
      '',
      '2026-12-02',
      log,
    )
    assert.deepEqual(baseline.floors, { critical: 0, high: 1, moderate: 0, low: 0, info: 0 })
    assert.deepEqual([...baseline.allow.keys()], ['GHSA-aaaa'])
    assert.match(lines[0], /GHSA-old expired/)
    assert.equal(audit.parseBaseline(JSON.stringify({ vulnerabilities: {} }), '', '2026-01-01', log).floors.high, 0)
    assert.equal(audit.parseBaseline(JSON.stringify({ packages: { web: { low: 2 } } }), 'web', '2026-01-01', log).floors.low, 2)
    assert.throws(() => audit.parseBaseline('{}', '', '2026-01-01', log), /"floors"/)
    assert.throws(() => audit.parseBaseline('{}', 'web', '2026-01-01', log), /packages\.web/)
    assert.throws(() => audit.parseBaseline('{"floors":{"high":-1}}', '', '2026-01-01', log), /whole number/)
    assert.throws(() => audit.parseBaseline('{"floors":{},"allow":[{}]}', '', '2026-01-01', log), /advisory id/)
    assert.throws(() => audit.parseBaseline('{"floors":{},"allow":[{"advisory":"x","expires":"soon"}]}', '', '2026-01-01', log), /YYYY-MM-DD/)
  })

  it('counts npm, pnpm and summary-only reports', () => {
    const npm = audit.countFindings(npmReport, new Map([['GHSA-aaaa', '2027-01-01']]))
    assert.deepEqual(npm.counts, { critical: 0, high: 0, moderate: 1, low: 1, info: 0 })
    assert.equal(npm.allowed.length, 2)
    const pnpm = audit.countFindings(
      { advisories: { 1: { severity: 'critical', github_advisory_id: 'GHSA-c', module_name: 'x' }, 2: { severity: 'low', url: 'https://x/GHSA-d' } } },
      new Map([['GHSA-d', '2027-01-01']]),
    )
    assert.deepEqual(pnpm.counts, { critical: 1, high: 0, moderate: 0, low: 0, info: 0 })
    assert.deepEqual(pnpm.allowed, ['package (GHSA-d)'])
    assert.equal(audit.countFindings({ metadata: { vulnerabilities: { high: 2 } } }, new Map()).counts.high, 2)
    assert.equal(audit.countFindings({ advisories: {}, metadata: { vulnerabilities: { high: 3 } } }, new Map(), 'summary').counts.high, 3)
    assert.throws(() => audit.countFindings({ advisories: {} }, new Map(), 'summary'), /metadata\.vulnerabilities/)
    assert.throws(() => audit.countFindings(null, new Map()), /not a JSON object/)
    assert.throws(() => audit.countFindings({ error: { code: 'ENOLOCK' } }, new Map()), /ENOLOCK/)
    assert.throws(() => audit.countFindings({}, new Map()), /no vulnerabilities/)
    assert.deepEqual(audit.regressions({ high: 2, low: 0 }, { critical: 0, high: 1, moderate: 0, low: 0, info: 0 }), ['high'])
  })

  it('runs the audit command and writes evidence', () => {
    const { dir, output } = workspace()
    write(dir, { 'baseline.json': JSON.stringify({ floors: { moderate: 1, low: 1 }, allow: [{ advisory: 'GHSA-aaaa', expires: '2099-01-01' }] }) })
    const summary = join(dir, 'summary.md')
    /** @type {any[]} */
    const spawned = []
    const spawnImpl = /** @type {any} */ ((/** @type {string} */ cmd, /** @type {string[]} */ args) => {
      spawned.push([cmd, ...args])
      return { stdout: JSON.stringify(npmReport), status: 1 }
    })
    const { log } = collect()
    const env = { 'INPUT_BASELINE-FILE': 'baseline.json', 'INPUT_EVIDENCE-DIRECTORY': 'ev', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }
    assert.equal(audit.run(env, { cwd: dir, spawnImpl, log, today: '2026-12-02' }), 0)
    assert.deepEqual(spawned[0], ['npm', 'audit', '--omit=dev', '--json'])
    assert.match(readFileSync(join(dir, 'ev/report.md'), 'utf8'), /\| high \| 0 \| 0 \| ok \|/)
    assert.match(readFileSync(summary, 'utf8'), /Dependency audit/)
    assert.match(readFileSync(output, 'utf8'), /regressed=\n/)
  })

  it('fails a regression from a report file', () => {
    const { dir } = workspace()
    write(dir, { 'b.json': '{"floors":{}}', 'r.json': JSON.stringify({ advisories: { 1: { severity: 'high', id: 9 } } }) })
    const { lines, log } = collect()
    assert.equal(audit.run({ 'INPUT_BASELINE-FILE': 'b.json', 'INPUT_REPORT-FILE': 'r.json' }, { cwd: dir, log }), 1)
    assert.match(lines.at(-1) ?? '', /regressed above its baseline: high/)
  })

  it('rejects bad inputs and non-JSON output', () => {
    const { dir } = workspace()
    write(dir, { 'b.json': '{"floors":{}}' })
    const { lines, log } = collect()
    assert.equal(audit.run({}, { cwd: dir, log }), 1)
    assert.equal(audit.run({ 'INPUT_BASELINE-FILE': 'b.json', 'INPUT_PACKAGE-MANAGER': 'yarn' }, { cwd: dir, log }), 1)
    assert.match(lines.at(-1) ?? '', /npm or pnpm/)
    const spawnImpl = /** @type {any} */ (() => ({ stdout: 'oops' }))
    assert.equal(audit.run({ 'INPUT_BASELINE-FILE': 'b.json', 'INPUT_PACKAGE-MANAGER': 'pnpm' }, { cwd: dir, log, spawnImpl }), 1)
    assert.match(lines.at(-1) ?? '', /did not return JSON/)
    assert.equal(audit.run({ 'INPUT_BASELINE-FILE': 'b.json', 'INPUT_COUNT-BY': 'x' }, { cwd: dir, log, spawnImpl }), 1)
    write(dir, { 'a.json': '{"floors":{"high":5},"allow":[{"advisory":"x","expires":"2099-01-01"}]}', 'r2.json': JSON.stringify({ metadata: { vulnerabilities: { high: 5 } } }) })
    assert.equal(audit.run({ 'INPUT_BASELINE-FILE': 'a.json', 'INPUT_REPORT-FILE': 'r2.json', 'INPUT_COUNT-BY': 'summary' }, { cwd: dir, log }), 0)
    assert.ok(lines.some((line) => line.includes('ignores "allow"')))
    const empty = /** @type {any} */ (() => ({}))
    assert.equal(audit.run({ 'INPUT_BASELINE-FILE': 'b.json' }, { cwd: dir, log, spawnImpl: empty }), 1)
  })
})

describe('evidence manifest', () => {
  it('writes and verifies a manifest', () => {
    const { dir, output } = workspace()
    write(dir, { 'ev/a.json': '{}', 'ev/sub/b.har': 'har' })
    const { log } = collect()
    const env = { INPUT_DIRECTORY: 'ev', 'INPUT_REQUIRED-FILES': 'a.json,sub/b.har', GITHUB_SHA: SHA, GITHUB_OUTPUT: output }
    assert.equal(manifest.run(env, { cwd: dir, log, now: () => new Date(0) }), 0)
    const written = JSON.parse(readFileSync(join(dir, 'ev/manifest.json'), 'utf8'))
    assert.equal(written.complete, true)
    assert.deepEqual(written.files.map((/** @type {any} */ file) => file.path), ['a.json', 'sub/b.har'])
    assert.equal(manifest.run({ ...env, INPUT_MODE: 'verify' }, { cwd: dir, log }), 0)

    writeFileSync(join(dir, 'ev/a.json'), '{"changed":true}')
    writeFileSync(join(dir, 'ev/extra.txt'), 'x')
    const tampered = collect()
    assert.equal(manifest.run({ ...env, INPUT_MODE: 'verify', 'INPUT_REQUIRED-FILES': 'a.json,c.txt' }, { cwd: dir, log: tampered.log }), 1)
    const errors = tampered.lines.filter((line) => line.startsWith('::error'))
    assert.deepEqual(errors, [
      '::error::a.json does not match its recorded SHA-256.',
      '::error::extra.txt is not in the manifest.',
      '::error::required record c.txt is missing.',
    ])
  })

  it('reports incomplete, missing or broken manifests', () => {
    const { dir } = workspace()
    write(dir, { 'ev/a.json': '{}' })
    const { lines, log } = collect()
    assert.equal(manifest.run({ INPUT_DIRECTORY: 'ev', 'INPUT_REQUIRED-FILES': 'b.json', INPUT_COMMIT: SHA }, { cwd: dir, log }), 1)
    assert.match(lines.at(-1) ?? '', /missing required records: b\.json/)
    assert.deepEqual(manifest.verifyManifest(join(dir, 'ev'), []), ['manifest says the evidence is incomplete.'])
    writeFileSync(join(dir, 'ev/manifest.json'), JSON.stringify({ complete: true, commit: 'x', files: [{ path: 'gone.txt' }] }))
    assert.deepEqual(manifest.verifyManifest(join(dir, 'ev'), []), ['manifest has no commit SHA.', 'a.json is not in the manifest.', 'gone.txt is listed but missing.'])
    assert.deepEqual(manifest.verifyManifest(join(dir, 'nope'), []), ['manifest.json is missing or not JSON.'])
    assert.equal(manifest.run({ INPUT_DIRECTORY: 'ev' }, { cwd: dir, log }), 1)
    assert.match(lines.at(-1) ?? '', /full commit SHA/)
    assert.equal(manifest.run({ INPUT_DIRECTORY: 'ev', INPUT_MODE: 'x' }, { cwd: dir, log }), 1)
    assert.equal(manifest.run({}, { cwd: dir, log }), 1)
  })
})

describe('slack alert', () => {
  it('posts a message', async () => {
    /** @type {any[]} */
    const calls = []
    const fetchImpl = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
      calls.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization })
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    })
    const env = { 'INPUT_SLACK-BOT-TOKEN': 'xoxb', 'INPUT_CHANNEL-ID': 'C123', GITHUB_WORKFLOW: 'Audit', GITHUB_REPOSITORY: 'o/r', GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '5' }
    assert.equal(await slack.run(env, { fetchImpl, log: () => {} }), 0)
    assert.equal(calls[0].body.text, 'Audit failed in o/r. https://github.com/o/r/actions/runs/5')
    assert.equal(calls[0].auth, 'Bearer xoxb')
    assert.equal(await slack.run({ ...env, INPUT_MESSAGE: 'hi', GITHUB_RUN_ID: '' }, { fetchImpl, log: () => {} }), 0)
    assert.equal(calls[1].body.text, 'hi')
  })

  it('fails on bad inputs or a Slack error', async () => {
    const { lines, log } = collect()
    assert.equal(await slack.run({}, { log }), 1)
    assert.equal(await slack.run({ 'INPUT_SLACK-BOT-TOKEN': 'x', 'INPUT_CHANNEL-ID': '#general' }, { log }), 1)
    const rejected = /** @type {any} */ (async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: 'channel_not_found' }) }))
    assert.equal(await slack.run({ 'INPUT_SLACK-BOT-TOKEN': 'x', 'INPUT_CHANNEL-ID': 'C1' }, { fetchImpl: rejected, log }), 1)
    assert.match(lines.at(-1) ?? '', /channel_not_found/)
    const broken = /** @type {any} */ (async () => ({ ok: false, status: 500, json: async () => { throw new Error('x') } }))
    assert.equal(await slack.run({ 'INPUT_SLACK-BOT-TOKEN': 'x', 'INPUT_CHANNEL-ID': 'C1' }, { fetchImpl: broken, log }), 1)
    assert.match(lines.at(-1) ?? '', /HTTP 500/)
  })
})
