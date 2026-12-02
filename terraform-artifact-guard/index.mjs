import { run } from '../src/checks/terraform-artifacts.mjs'

process.exitCode = run(process.env)
