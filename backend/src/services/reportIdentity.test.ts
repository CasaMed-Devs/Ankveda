import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ReportDoc } from '../types';
import { neverGenerated, oneReportPerKey, pickExisting, reportKey, reportKeyOf, reuseTransition, STALE_PROCESSING_MS } from './reportIdentity';

const NOW = 1_800_000_000_000;

test('key: same type and details are the same report, whatever the case, spacing or field order', () => {
  assert.equal(
    reportKey('name', { fullName: 'Navya', dob: '2001-08-14' }, 'Navya'),
    reportKey('name', { dob: '2001-08-14', fullName: '  navya ' }, 'Navya'),
  );
  assert.equal(
    reportKey('compatibility', { fullName: 'Navya', dob: '2001-08-14', partnerName: 'Kaushik  Rao', partnerDob: '2000-09-11' }, 'Navya'),
    reportKey('compatibility', { fullName: 'navya', dob: '2001-08-14', partnerName: 'kaushik rao', partnerDob: '2000-09-11' }, 'Navya'),
  );
});

test('key: any different detail is a different report', () => {
  const base = reportKey('name', { fullName: 'Navya', dob: '2001-08-14' }, 'Navya');
  assert.notEqual(base, reportKey('name', { fullName: 'Navya', dob: '2001-08-15' }, 'Navya'));
  assert.notEqual(base, reportKey('career', { fullName: 'Navya', dob: '2001-08-14' }, 'Navya'));
  assert.notEqual(
    reportKey('compatibility', { fullName: 'Navya', dob: '2001-08-14', partnerName: 'Kaushik', partnerDob: '1999-09-11' }, 'Navya'),
    reportKey('compatibility', { fullName: 'Navya', dob: '2001-08-14', partnerName: 'Kaushik', partnerDob: '2000-09-11' }, 'Navya'),
  );
  assert.notEqual(
    reportKey('future', { dob: '2001-08-14', period: '3m' }, 'Navya'),
    reportKey('future', { dob: '2001-08-14', period: '12m' }, 'Navya'),
  );
});

test('key: reports without a name field are written for the profile name', () => {
  const phone = { phone: '9263152826', dob: '2001-08-14' };
  assert.equal(reportKey('phone', phone, 'Navya'), reportKey('phone', phone, ' navya'));
  assert.notEqual(reportKey('phone', phone, 'Navya'), reportKey('phone', phone, 'Navya Sharma'));
});

test('key: an empty optional field is the same as not giving it', () => {
  assert.equal(
    reportKey('career', { fullName: 'Navya', dob: '2001-08-14', careerFocus: ' ' }, 'Navya'),
    reportKey('career', { fullName: 'Navya', dob: '2001-08-14' }, 'Navya'),
  );
});

test('key: a stored report matches a new request with the same details', () => {
  const stored = { type: 'phone', input: { phone: '9263152826', dob: '2001-08-14' }, profileSnapshot: { fullName: 'Navya', dob: '2001-08-14' } } as const;
  assert.equal(reportKeyOf(stored), reportKey('phone', { dob: '2001-08-14', phone: '9263152826' }, 'Navya'));
});

const r = (status: ReportDoc['status'], createdAt: number, extra: Partial<ReportDoc> = {}) => ({
  status,
  createdAt,
  updatedAt: extra.updatedAt ?? createdAt,
  purchase: extra.purchase,
});

test('pick: a finished report wins over newer locked or failed copies', () => {
  const picked = pickExisting([
    { id: 'locked', report: r('locked', NOW - 1_000) },
    { id: 'done', report: r('complete', NOW - 9_000) },
    { id: 'failed', report: r('failed', NOW - 500) },
  ], NOW);
  assert.equal(picked?.id, 'done');
});

test('pick: a bought copy wins over an unbought one, then the newest', () => {
  const purchase = { orderId: 'o', paymentId: 'p', amountInPaise: 29900, paidAt: NOW, revokedAt: null };
  assert.equal(pickExisting([{ id: 'new', report: r('locked', NOW - 1) }, { id: 'bought', report: r('locked', NOW - 9, { purchase }) }], NOW)?.id, 'bought');
  assert.equal(pickExisting([{ id: 'old', report: r('locked', NOW - 9) }, { id: 'new', report: r('locked', NOW - 1) }], NOW)?.id, 'new');
  assert.equal(pickExisting([], NOW), null);
});

test('pick: a report stuck in processing ranks as failed', () => {
  const stuck = r('processing', NOW - STALE_PROCESSING_MS - 10_000);
  assert.equal(pickExisting([{ id: 'stuck', report: stuck }, { id: 'locked', report: r('locked', NOW - 99_000_000) }], NOW)?.id, 'locked');
});

test('reuse: a finished or generating report is never generated again', () => {
  assert.equal(reuseTransition(r('complete', NOW - 1), true, NOW), 'keep');
  assert.equal(reuseTransition(r('processing', NOW - 1_000), true, NOW), 'keep');
});

test('reuse: a locked or failed report starts when the user can read it, else stays / goes back to locked', () => {
  assert.equal(reuseTransition(r('locked', NOW - 1), true, NOW), 'start');
  assert.equal(reuseTransition(r('failed', NOW - 1), true, NOW), 'start');
  assert.equal(reuseTransition(r('processing', NOW - STALE_PROCESSING_MS - 1), true, NOW), 'start');
  assert.equal(reuseTransition(r('locked', NOW - 1), false, NOW), 'keep');
  assert.equal(reuseTransition(r('failed', NOW - 1), false, NOW), 'lock');
});

const listed = (id: string, input: ReportDoc['input'], status: ReportDoc['status'], createdAt: number, extra: Partial<ReportDoc> = {}) => ({
  id,
  type: (extra.type ?? 'name') as ReportDoc['type'],
  input,
  profileSnapshot: { fullName: 'Navya', dob: '2001-08-14' },
  status,
  createdAt,
  updatedAt: createdAt,
  purchase: extra.purchase,
  saved: extra.saved ?? false,
});

test('list: identical copies show once (the finished one), different details all show, order kept', () => {
  const same = { fullName: 'Navya', dob: '2001-08-14' };
  const reports = [
    listed('copy-new', same, 'complete', NOW - 1_000),
    listed('other-dob', { fullName: 'Navya', dob: '2001-08-15' }, 'complete', NOW - 2_000),
    listed('copy-mid', same, 'complete', NOW - 3_000, { saved: true }),
    listed('copy-old', same, 'failed', NOW - 4_000),
    listed('phone', { phone: '9263152826', dob: '2001-08-14' }, 'locked', NOW - 5_000, { type: 'phone' }),
    listed('phone-copy', { phone: '9263152826', dob: '2001-08-14' }, 'locked', NOW - 6_000, { type: 'phone' }),
  ];
  // The saved copy wins among finished ones; the newest locked phone report is shown.
  assert.deepEqual(oneReportPerKey(reports, NOW).map((r) => r.id), ['other-dob', 'copy-mid', 'phone']);
});

test('list: a bought copy is the one shown, even if a newer unbought copy exists', () => {
  const purchase = { orderId: 'o', paymentId: 'p', amountInPaise: 29900, paidAt: NOW, revokedAt: null };
  const input = { fullName: 'Navya', dob: '2001-08-14', partnerName: 'Kaushik', partnerDob: '2000-09-11' };
  const reports = [
    listed('newer', input, 'locked', NOW - 1_000, { type: 'compatibility' }),
    listed('bought', input, 'locked', NOW - 9_000, { type: 'compatibility', purchase }),
  ];
  assert.deepEqual(oneReportPerKey(reports, NOW).map((r) => r.id), ['bought']);
});

test('one per type: only a report that was never generated takes new details', () => {
  const content = { headline: 'h' } as unknown as ReportDoc['content'];
  assert.equal(neverGenerated({ status: 'locked', updatedAt: NOW, content: null }, NOW), true);
  assert.equal(neverGenerated({ status: 'failed', updatedAt: NOW, content: null }, NOW), true);
  assert.equal(neverGenerated({ status: 'processing', updatedAt: NOW - STALE_PROCESSING_MS - 1, content: null }, NOW), true);
  assert.equal(neverGenerated({ status: 'processing', updatedAt: NOW - 1_000, content: null }, NOW), false);
  assert.equal(neverGenerated({ status: 'complete', updatedAt: NOW, content }, NOW), false);
  // Locked again after the subscription lapsed: it was generated, so its details never change.
  assert.equal(neverGenerated({ status: 'locked', updatedAt: NOW, content }, NOW), false);
});

test('one per type: any report of the type is reused, the finished one first', () => {
  const picked = pickExisting([
    { id: 'kaushik-locked', report: r('locked', NOW - 1_000) },
    { id: 'thoushit-done', report: r('complete', NOW - 50_000) },
  ], NOW);
  assert.equal(picked?.id, 'thoushit-done');
});
