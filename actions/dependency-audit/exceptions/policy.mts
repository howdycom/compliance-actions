export type Scope = 'production' | 'all';

export interface Advisory {
  id: string;
  package: string;
  severity: string;
  title: string;
  url: string;
  range: string;
  scopes: Scope[];
}

export interface AuditException {
  id: string;
  package: string;
  advisories: string[];
  owner: string;
  approver: string;
  approved: string;
  expires: string;
}

export interface Evaluation {
  blocking: Advisory[];
  expired: { advisory: Advisory; exception: AuditException }[];
  covered: { advisory: Advisory; exception: AuditException }[];
  informational: Advisory[];
  stale: AuditException[];
  failed: boolean;
}

const SEVERITY_ORDER = ['critical', 'high', 'moderate', 'low', 'info'];
const BLOCKING_SEVERITIES = new Set(['critical', 'high']);
const GHSA_RE = /^GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}$/;
const STRING_FIELDS = ['id', 'package', 'owner', 'approver'] as const;
const DATE_FIELDS = ['approved', 'expires'] as const;

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function parseExceptions(raw: unknown): AuditException[] {
  const list = (raw as { exceptions?: unknown } | null)?.exceptions;
  if (!Array.isArray(list)) {
    throw new Error(
      'Exception file must be a JSON object with an "exceptions" array.'
    );
  }

  const errors: string[] = [];
  const seenIds = new Set<string>();

  list.forEach((entry: Record<string, unknown>, index) => {
    const label = `exceptions[${index}]`;
    if (typeof entry !== 'object' || entry === null) {
      errors.push(`${label} must be an object.`);
      return;
    }
    for (const field of STRING_FIELDS) {
      if (typeof entry[field] !== 'string' || entry[field] === '') {
        errors.push(`${label}.${field} must be a non-empty string.`);
      }
    }
    for (const field of DATE_FIELDS) {
      if (!isIsoDate(entry[field])) {
        errors.push(`${label}.${field} must be a YYYY-MM-DD date.`);
      }
    }
    if (
      isIsoDate(entry.approved) &&
      isIsoDate(entry.expires) &&
      entry.expires < entry.approved
    ) {
      errors.push(`${label}.expires must not be before approved.`);
    }
    const advisories = entry.advisories;
    if (
      !Array.isArray(advisories) ||
      advisories.length === 0 ||
      !advisories.every(id => typeof id === 'string' && GHSA_RE.test(id))
    ) {
      errors.push(
        `${label}.advisories must be a non-empty list of GHSA identifiers.`
      );
    }
    if (typeof entry.id === 'string') {
      if (seenIds.has(entry.id)) {
        errors.push(`${label}.id "${entry.id}" is used more than once.`);
      }
      seenIds.add(entry.id);
    }
  });

  if (errors.length > 0) {
    throw new Error(`Invalid exception file:\n- ${errors.join('\n- ')}`);
  }
  return list as AuditException[];
}

export function collectAdvisories(raw: unknown, scope: Scope): Advisory[] {
  const report = raw as {
    error?: unknown;
    vulnerabilities?: unknown;
  } | null;
  if (report?.error !== undefined) {
    throw new Error(
      `The ${scope} audit failed: ${JSON.stringify(report.error)}`
    );
  }
  if (typeof report?.vulnerabilities !== 'object' || !report.vulnerabilities) {
    throw new Error(
      `The ${scope} audit output is not an npm audit JSON report.`
    );
  }

  const found = new Map<string, Advisory>();
  for (const [name, entry] of Object.entries(
    report.vulnerabilities as Record<string, { via?: unknown }>
  )) {
    const via = Array.isArray(entry.via) ? entry.via : [];
    for (const source of via) {
      // String entries name the dependency the advisory came through.
      if (typeof source !== 'object' || source === null) continue;
      const { url, severity, title, range } = source as Record<string, string>;
      const id = String(url).split('/').pop() as string;
      found.set(`${name}|${id}`, {
        id,
        package: name,
        severity,
        title,
        url,
        range,
        scopes: [scope],
      });
    }
  }
  return [...found.values()];
}

export function mergeScopes(
  production: Advisory[],
  all: Advisory[]
): Advisory[] {
  const merged = new Map<string, Advisory>();
  for (const advisory of [...production, ...all]) {
    const key = `${advisory.package}|${advisory.id}`;
    const existing = merged.get(key);
    if (existing) {
      existing.scopes = [...existing.scopes, ...advisory.scopes];
    } else {
      merged.set(key, { ...advisory, scopes: [...advisory.scopes] });
    }
  }
  return [...merged.values()].sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      a.package.localeCompare(b.package) ||
      a.id.localeCompare(b.id)
  );
}

export function evaluate(
  advisories: Advisory[],
  exceptions: AuditException[],
  today: string
): Evaluation {
  const result: Evaluation = {
    blocking: [],
    expired: [],
    covered: [],
    informational: [],
    stale: [],
    failed: false,
  };
  const used = new Set<AuditException>();

  for (const advisory of advisories) {
    const exception = exceptions.find(
      candidate =>
        candidate.package === advisory.package &&
        candidate.advisories.includes(advisory.id)
    );
    if (exception) {
      used.add(exception);
      // An exception is valid through its expiry date.
      const bucket =
        today > exception.expires ? result.expired : result.covered;
      bucket.push({ advisory, exception });
    } else if (BLOCKING_SEVERITIES.has(advisory.severity)) {
      result.blocking.push(advisory);
    } else {
      result.informational.push(advisory);
    }
  }

  result.stale = exceptions.filter(exception => !used.has(exception));
  result.failed = result.blocking.length > 0 || result.expired.length > 0;
  return result;
}
