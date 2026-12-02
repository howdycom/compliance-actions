import { run } from '../src/checks/dependency-audit.mjs'

process.exitCode = run(process.env)
