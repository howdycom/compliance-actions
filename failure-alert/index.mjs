import { run } from '../src/checks/slack-alert.mjs'

process.exitCode = await run(process.env)
