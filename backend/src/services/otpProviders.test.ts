import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describeOtpChanges } from './admin/otpProvider';
import { buildCounters, buildProviderChain, parseOtpConfig, redactUrlSecrets, resolveOtpProvider } from './otpProviders';

test('chain: selected, other SMS provider, then default key', () => {
  assert.deepEqual(buildProviderChain('voicensms'), ['voicensms', 'cil', 'default']);
  assert.deepEqual(buildProviderChain('cil'), ['cil', 'voicensms', 'default']);
  assert.deepEqual(buildProviderChain('default'), ['default']);
});

test('resend swaps the two SMS providers; default key stays last', () => {
  assert.deepEqual(buildProviderChain('voicensms', true), ['cil', 'voicensms', 'default']);
  assert.deepEqual(buildProviderChain('cil', true), ['voicensms', 'cil', 'default']);
  assert.deepEqual(buildProviderChain('default', true), ['default']);
});

test('config: missing or invalid values mean VoiceNSMS for everyone', () => {
  const empty = parseOtpConfig(undefined);
  assert.equal(empty.everyoneProvider, 'voicensms');
  assert.deepEqual(empty.testUserPhoneNumbers, []);
  const c = parseOtpConfig({ everyoneProvider: 'junk', testProvider: 'cil', testUserPhoneNumbers: ['+91 98765 43210', '9876543210', '123'] });
  assert.equal(c.everyoneProvider, 'voicensms');
  assert.equal(c.testProvider, 'cil');
  assert.deepEqual(c.testUserPhoneNumbers, ['9876543210']);
});

test('test numbers use the test provider, everyone else the default one', () => {
  const c = { everyoneProvider: 'voicensms', testProvider: 'cil', testUserPhoneNumbers: ['9876543210'] } as const;
  assert.deepEqual(resolveOtpProvider({ ...c, testUserPhoneNumbers: [...c.testUserPhoneNumbers] }, '9876543210'), { audience: 'test', provider: 'cil' });
  assert.deepEqual(resolveOtpProvider({ ...c, testUserPhoneNumbers: [...c.testUserPhoneNumbers] }, '9000000000'), { audience: 'everyone', provider: 'voicensms' });
});

test('counters: attempts, fallback hops, resend and final provider', () => {
  const { counters, final, fallbacks } = buildCounters(
    'everyone',
    'voicensms',
    [
      { provider: 'voicensms', ok: false, ms: 10 },
      { provider: 'cil', ok: true, ms: 20 },
    ],
    true,
  );
  assert.equal(final, 'cil');
  assert.equal(fallbacks, 1);
  assert.equal(counters['everyone__requests'], 1);
  assert.equal(counters['everyone__resend'], 1);
  assert.equal(counters['everyone__fail__voicensms'], 1);
  assert.equal(counters['everyone__fallback__voicensms__to__cil'], 1);
  assert.equal(counters['everyone__final__cil'], 1);
});

test('redaction hides SMS credentials in provider error text', () => {
  const out = redactUrlSecrets('timeout at http://x/MoreSms.aspx?uid=abc&pwd=p%40ss&mobiles=9&ukey=SECRET');
  assert.ok(!out.includes('abc') && !out.includes('p%40ss') && !out.includes('SECRET'));
  assert.ok(out.includes('mobiles=9'));
});

test('change descriptions', () => {
  assert.deepEqual(
    describeOtpChanges(
      { everyoneProvider: 'voicensms', testProvider: 'cil', testUserPhoneNumbers: [] },
      { everyoneProvider: 'cil', testProvider: 'cil', testUserPhoneNumbers: ['9876543210'] },
    ),
    ['Everyone: voicensms → cil', 'Added test number 9876543210'],
  );
});
