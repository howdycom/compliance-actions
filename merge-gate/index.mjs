import { run } from '../src/merge-gate/main.mjs'

process.exitCode = await run(process.env)
