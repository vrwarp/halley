import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findErrorLogCalls } from './log-codes-detect.mjs';

test('finds error log calls and their codes', () => {
  const src = [
    "logger.error('a', { code: 'PREVIEW_READY_TIMEOUT', err });",
    "logger.error('b (with parens)', { err, note: 'code: NOPE' });",
    'logger.error(`c ${x}`, {',
    '  // code: IN_A_COMMENT',
    '  code: LogCodes.PUBLISH_FAILED,',
    '});',
    "log('error', 'd', { code: `EMAIL_${kind}_ERROR` });",
    "logger.warn('e', { });",
  ].join('\n');
  const calls = findErrorLogCalls(src);
  assert.deepEqual(
    calls.map((c) => [c.line, c.code]),
    [
      [1, 'PREVIEW_READY_TIMEOUT'],
      [2, null],
      [3, 'LogCodes.PUBLISH_FAILED'],
      [7, 'EMAIL_*_ERROR'],
    ],
  );
});
