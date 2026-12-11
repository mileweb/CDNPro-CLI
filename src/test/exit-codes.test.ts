import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { httpStatusToCode, EXIT_CODES } from '../cli/errors';

test('409 has its own CONFLICT exit code', () => {
  assert.equal(httpStatusToCode(409), 'CONFLICT');
  assert.equal(EXIT_CODES.CONFLICT, 12);
});

test('the existing status mappings are unchanged', () => {
  const expected: Array<[number | undefined, string]> = [
    [400, 'VALIDATION'],
    [401, 'AUTH_ERROR'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [412, 'PRECONDITION_FAILED'],
    [429, 'RATE_LIMITED'],
    [500, 'SERVER_ERROR'],
    [503, 'SERVER_ERROR'],
    [418, 'ERROR'],
    [undefined, 'ERROR'],
  ];
  for (const [status, code] of expected) {
    assert.equal(httpStatusToCode(status), code, String(status));
  }
});

test('exit codes stay unique', () => {
  const values = Object.values(EXIT_CODES);
  assert.equal(new Set(values).size, values.length);
});
