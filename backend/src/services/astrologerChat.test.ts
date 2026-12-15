import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nowParts, stripNow, withNow } from './astrologerChat';

const at = new Date('2026-12-07T10:15:00Z'); // 3:45 PM in India

test('nowParts gives the date and time in the user time zone, defaulting to India', () => {
  const india = nowParts(undefined, at);
  assert.equal(india.timeZone, 'Asia/Kolkata');
  assert.match(india.date, /Monday/);
  assert.match(india.date, /7 December 2026/);
  assert.match(india.time, /3:45 PM/);

  const ny = nowParts('America/New_York', at);
  assert.match(ny.time, /5:15 AM/);
});

test('an invalid time zone falls back to India', () => {
  assert.equal(nowParts('Not/AZone', at).timeZone, 'Asia/Kolkata');
});

test('withNow adds the date line and stripNow removes it', () => {
  const sent = withNow('What is today date?', 'Asia/Kolkata', at);
  assert.match(sent, /^\[Current date: Monday, 7 December 2026, current time: 3:45 PM \(Asia\/Kolkata\)\./);
  assert.equal(stripNow(sent), 'What is today date?');
  assert.equal(stripNow('Plain message'), 'Plain message');
  assert.equal(stripNow(withNow('line 1\nline 2', undefined, at)), 'line 1\nline 2');
});
