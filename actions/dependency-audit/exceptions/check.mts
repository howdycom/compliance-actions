import { readFileSync } from 'node:fs';
import { collectAdvisories, evaluate, mergeScopes, parseExceptions } from './policy.mts';

function readJson(path: string | undefined): unknown {
  if (!path) throw new Error('Missing input path.');
  return JSON.parse(readFileSync(path, 'utf8'));
}

try {
  const production = collectAdvisories(readJson(process.env.PRODUCTION_REPORT), 'production');
  const all = collectAdvisories(readJson(process.env.FULL_REPORT), 'all');
  const exceptions = parseExceptions(readJson(process.env.EXCEPTIONS_PATH));
  const result = evaluate(mergeScopes(production, all), exceptions, new Date().toISOString().slice(0, 10));
  console.log(`Dependency audit: ${result.blocking.length} blocking, ${result.expired.length} expired.`);
  process.exitCode = result.failed ? 1 : 0;
} catch {
  console.error('Dependency audit or exception data is invalid.');
  process.exitCode = 2;
}
