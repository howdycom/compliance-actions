import { readFileSync } from 'node:fs';

const severities = ['critical', 'high', 'moderate', 'low', 'info'];

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function counts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a severity count map.');
  }
  return severities.map(severity => {
    const count = value[severity] ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error('Invalid severity count.');
    }
    return count;
  });
}

const [, , reportPath, baselinePath] = process.argv;
try {
  const report = readJson(reportPath);
  const source = report?.metadata?.vulnerabilities;
  if (report?.error || !source || !severities.some(severity => Object.hasOwn(source, severity))) {
    throw new Error('Audit did not return severity counts.');
  }
  const current = counts(source);
  const baseline = baselinePath ? readJson(baselinePath) : {};
  const limits = counts(baseline?.vulnerabilities ?? baseline);
  for (const [index, severity] of severities.entries()) {
    console.log(`${severity}: ${current[index]} (allowed ${limits[index]})`);
  }
  process.exitCode = Number(current.some((count, index) => count > limits[index]));
} catch {
  console.error('Audit report or severity baseline is unreadable or invalid.');
  process.exitCode = 1;
}
