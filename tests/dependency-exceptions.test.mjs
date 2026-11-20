import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectAdvisories, evaluate, mergeScopes, parseExceptions,
} from '../actions/dependency-audit/exceptions/policy.mts';

const id = 'GHSA-aaaa-bbbb-cccc';
const npm = { vulnerabilities: { sample: { via: [
  { url: `https://github.com/advisories/${id}`, severity: 'high' },
  'transitive-dependency',
] } } };
const exception = {
  id: 'sample-exception', package: 'sample', advisories: [id],
  owner: 'maintainer', approver: 'reviewer', approved: '2025-01-01', expires: '2025-01-02',
};

test('merges audit scopes and applies caller exceptions through expiry day', () => {
  const entries = mergeScopes(collectAdvisories(npm, 'production'), collectAdvisories(npm, 'all'));
  const exceptions = parseExceptions({ exceptions: [exception] });
  assert.deepEqual(entries[0].scopes, ['production', 'all']);
  assert.equal(evaluate(entries, [], '2025-01-01').failed, true);
  assert.equal(evaluate(entries, exceptions, '2025-01-02').failed, false);
  assert.equal(evaluate(entries, exceptions, '2025-01-03').expired.length, 1);
});

test('rejects registry errors and malformed exceptions', () => {
  assert.throws(() => collectAdvisories({ error: {} }, 'all'));
  assert.throws(() => parseExceptions({ exceptions: [{ ...exception, expires: '2025-02-30' }] }));
});
