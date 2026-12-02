/**
 * Post one message to a Slack channel with chat.postMessage. Used to tell an
 * owner that a scheduled control failed or was cancelled.
 */

import { errorMessage, input, neutralize } from '../lib/action.mjs'

const SLACK_URL = 'https://slack.com/api/chat.postMessage'

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ log?: (line: string) => void, fetchImpl?: typeof fetch }} [deps]
 * @returns {Promise<number>}
 */
export async function run(env, deps = {}) {
  const log = deps.log ?? ((line) => console.log(line))
  try {
    const token = input(env, 'slack-bot-token')
    const channel = input(env, 'channel-id')
    if (!token || !channel) throw new Error('Inputs "slack-bot-token" and "channel-id" are required.')
    if (!/^[A-Z0-9]+$/.test(channel)) throw new Error('Input "channel-id" must be a Slack channel ID, not a name.')
    const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : ''
    const text = input(env, 'message', `${env.GITHUB_WORKFLOW ?? 'A workflow'} failed in ${env.GITHUB_REPOSITORY ?? 'this repository'}. ${runUrl}`.trim())
    const response = await (deps.fetchImpl ?? globalThis.fetch)(SLACK_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel, text, unfurl_links: false }),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok || body.ok !== true) throw new Error(`Slack rejected the message: ${body.error ?? `HTTP ${response.status}`}`)
    log('Alert posted.')
    return 0
  } catch (error) {
    log(`::error::${neutralize(errorMessage(error))}`)
    return 1
  }
}
