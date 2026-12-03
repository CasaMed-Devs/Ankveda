import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ReportPurchase, ReportType, StoredEntitlement, UserDoc } from '../types';
import { buildMetaEventDoc, metaEventDocId } from './metaEventRules';
import {
  canGenerate,
  includedTypeOf,
  includedTypeOnActivation,
  isLegacySubscriber,
  PAID_REPORT_TYPES,
  pickDecision,
  reportAccess,
  reportAccessOf,
  reportCheckoutState,
  reportOrderAction,
  reusableReportOrder,
} from './reportAccess';

const DAY = 86_400_000;
const purchase = (over: Partial<ReportPurchase> = {}): ReportPurchase => ({
  orderId: 'order_1',
  paymentId: 'pay_1',
  amountInPaise: 29_900,
  paidAt: Date.now(),
  revokedAt: null,
  ...over,
});
const report = (type: ReportType, p: ReportPurchase | null = null) => ({ type, purchase: p });
const user = (entitlement: Partial<StoredEntitlement> | null) =>
  ({
    entitlement: entitlement
      ? { status: 'active', subscriptionId: 'sub_1', planId: 'p', planName: 'Premium', currentPeriodEnd: Date.now() + 10 * DAY, cancelAtPeriodEnd: false, ...entitlement }
      : null,
  }) as UserDoc;

const picked = (type: ReportType, entitlement: Partial<StoredEntitlement> | null = { status: 'active' }) =>
  ({ ...user(entitlement), includedReport: { type, source: 'user_pick', reportId: 'r1', chosenAt: Date.now() } }) as UserDoc;

test('the included type is the user pick; past subscribers without a pick keep Name; others have none', () => {
  assert.equal(includedTypeOf(picked('career')), 'career');
  // Picked, never subscribed: still their type.
  assert.equal(includedTypeOf(picked('car', null)), 'car');
  // Subscribed (or trialled, or granted) before picking existed → Name.
  assert.equal(includedTypeOf(user({ status: 'active' })), 'name');
  assert.equal(includedTypeOf(user({ status: 'expired', currentPeriodEnd: Date.now() - DAY })), 'name');
  assert.equal(includedTypeOf({ ...user(null), trialUsedAt: Date.now() } as UserDoc), 'name');
  // Never paid (or only opened a checkout): must pick.
  assert.equal(includedTypeOf(user(null)), null);
  assert.equal(includedTypeOf(user({ status: 'created' })), null);
  assert.equal(isLegacySubscriber(user({ status: 'created' })), false);
  assert.equal(includedTypeOf(null), null);
});

test('first access bought from a report: that report type becomes the included one, unless paid before', () => {
  const now = 1_000;
  const checkout = { type: 'phone' as const, reportId: 'rp' };
  // Picked Career, never paid, trial bought from a Phone report → Phone.
  const fresh = { ...picked('career', null), trialUsedAt: null } as UserDoc;
  assert.deepEqual(includedTypeOnActivation(fresh, checkout, now), { type: 'phone', source: 'checkout', reportId: 'rp', chosenAt: now });
  // An opened-but-unpaid checkout ('created') still counts as never paid.
  assert.equal(includedTypeOnActivation({ ...picked('career', { status: 'created' }) } as UserDoc, checkout, now)?.type, 'phone');
  // Same type as the pick, or no checkout report → keep the pick.
  assert.equal(includedTypeOnActivation(picked('phone', null), checkout, now), null);
  assert.equal(includedTypeOnActivation(fresh, null, now), null);
  // Paid before (trial used / lapsed plan / legacy Name) → frozen.
  assert.equal(includedTypeOnActivation({ ...fresh, trialUsedAt: 5 } as UserDoc, checkout, now), null);
  assert.equal(includedTypeOnActivation(picked('career', { status: 'expired', currentPeriodEnd: 1 }), checkout, now), null);
  assert.equal(includedTypeOnActivation(user({ status: 'cancelled', currentPeriodEnd: 1 }), checkout, now), null);
});

test('the first pick is final', () => {
  assert.equal(pickDecision(null, 'career'), 'set');
  assert.equal(pickDecision('career', 'career'), 'same');
  assert.equal(pickDecision('career', 'name'), 'final');
  // Legacy Name subscribers cannot switch to another type either.
  assert.equal(pickDecision(includedTypeOf(user({ status: 'active' })), 'car'), 'final');
});

test('subscribed: the picked type opens, Name is then a paid type like the others', () => {
  const career = picked('career');
  assert.equal(reportAccess(career, report('career')), 'open');
  assert.equal(canGenerate(career, report('career')), true);
  assert.equal(reportAccess(career, report('name')), 'purchase_required');
  assert.equal(reportAccess(career, report('name', purchase())), 'open');
  // Picked but not subscribed: locked like everything else.
  assert.equal(reportAccess(picked('career', null), report('career')), 'subscription_required');
  // Subscribed with no pick and no legacy (impossible in practice, e.g. a raw doc): nothing included.
  assert.equal(reportAccessOf(true, report('name')), 'purchase_required');
});

test('without an active subscription every report is locked — included and purchased ones too', () => {
  assert.equal(reportAccessOf(false, report('name')), 'subscription_required');
  assert.equal(reportAccessOf(false, report('career', purchase())), 'subscription_required');
  assert.equal(reportAccess(user(null), report('name')), 'subscription_required');
  // Trial / plan ended.
  assert.equal(reportAccess(user({ status: 'cancelled', currentPeriodEnd: Date.now() - DAY }), report('name')), 'subscription_required');
  assert.equal(reportAccess(user({ status: 'expired' }), report('car', purchase())), 'subscription_required');
});

test('subscribed: Name opens, other types need a purchase, a purchase opens them', () => {
  const subscribed = user({ status: 'active' });
  assert.equal(reportAccess(subscribed, report('name')), 'open');
  assert.equal(reportAccess(subscribed, report('compatibility')), 'purchase_required');
  assert.equal(reportAccess(subscribed, report('compatibility', purchase())), 'open');
  // A trial counts as subscribed.
  assert.equal(reportAccess(user({ status: 'authenticated' }), report('name')), 'open');
  // Cancelled but still inside the paid period.
  assert.equal(reportAccess(user({ status: 'cancelled', currentPeriodEnd: Date.now() + DAY }), report('car', purchase())), 'open');
});

test('a fully refunded purchase no longer unlocks the report', () => {
  assert.equal(reportAccessOf(true, report('future', purchase({ revokedAt: Date.now() }))), 'purchase_required');
});

test('generation only when readable', () => {
  assert.equal(canGenerate(user({ status: 'active' }), report('name')), true);
  assert.equal(canGenerate(user({ status: 'active' }), report('career')), false);
  assert.equal(canGenerate(user(null), report('career', purchase())), false);
  assert.equal(canGenerate(null, report('name')), false);
});

// ── Settlement ──────────────────────────────────────────────────────────────────

const open = { status: 'created' as const, paymentId: null };

test('captured payment buys the report; a repeat delivery changes nothing', () => {
  assert.equal(reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'captured', order: open, report: report('car') }), 'grant');
  assert.equal(
    reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'captured', order: { status: 'paid', paymentId: 'pay_1' }, report: report('car', purchase()) }),
    'already_granted',
  );
});

test('a second payment for a report that is already bought is refunded', () => {
  assert.equal(
    reportOrderAction({ paymentId: 'pay_2', paymentStatus: 'captured', order: open, report: report('car', purchase({ paymentId: 'pay_1' })) }),
    'refund',
  );
  // Report gone (account deleted) → refund.
  assert.equal(reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'captured', order: open, report: null }), 'refund');
  // Already refunded as a duplicate → nothing more.
  assert.equal(
    reportOrderAction({ paymentId: 'pay_2', paymentStatus: 'captured', order: { status: 'duplicate_refunded', paymentId: 'pay_2' }, report: report('car', purchase()) }),
    'record_only',
  );
});

test('a purchase revoked by refund can be bought again with a new payment', () => {
  assert.equal(
    reportOrderAction({ paymentId: 'pay_3', paymentStatus: 'captured', order: open, report: report('car', purchase({ revokedAt: Date.now() })) }),
    'grant',
  );
});

test('authorised → capture; created → pending; failed → failed only while unpaid', () => {
  assert.equal(reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'authorized', order: open, report: report('car') }), 'capture');
  assert.equal(reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'created', order: open, report: report('car') }), 'pending');
  assert.equal(reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'failed', order: open, report: report('car') }), 'failed');
  assert.equal(
    reportOrderAction({ paymentId: 'pay_9', paymentStatus: 'failed', order: { status: 'paid', paymentId: 'pay_1' }, report: report('car', purchase()) }),
    'record_only',
  );
});

test('full refund of the buying payment revokes; partial refund or another payment does not', () => {
  const bought = report('car', purchase({ paymentId: 'pay_1' }));
  const paid = { status: 'paid' as const, paymentId: 'pay_1' };
  assert.equal(reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'refunded', order: paid, report: bought }), 'revoke');
  assert.equal(reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'partially_refunded', order: paid, report: bought }), 'record_only');
  assert.equal(reportOrderAction({ paymentId: 'pay_2', paymentStatus: 'refunded', order: open, report: bought }), 'record_only');
  // Already revoked → no second revoke.
  assert.equal(
    reportOrderAction({ paymentId: 'pay_1', paymentStatus: 'refunded', order: paid, report: report('car', purchase({ revokedAt: 1 })) }),
    'record_only',
  );
});

test('checkout state for the app', () => {
  assert.equal(reportCheckoutState(report('car', purchase()), 'captured'), 'confirmed');
  assert.equal(reportCheckoutState(report('car'), 'failed'), 'failed');
  assert.equal(reportCheckoutState(report('car'), 'created'), 'pending');
  assert.equal(reportCheckoutState(report('car'), null), 'pending');
});

test('an open order is reused only while unpaid and at the current price', () => {
  assert.equal(reusableReportOrder({ status: 'created', amountInPaise: 29_900 }, 29_900), true);
  assert.equal(reusableReportOrder({ status: 'failed', amountInPaise: 29_900 }, 29_900), true);
  assert.equal(reusableReportOrder({ status: 'created', amountInPaise: 29_900 }, 19_900), false);
  assert.equal(reusableReportOrder({ status: 'paid', amountInPaise: 29_900 }, 29_900), false);
  assert.equal(reusableReportOrder(null, 29_900), false);
});

test('Meta Purchase of a report is deduplicated by order id', () => {
  assert.equal(metaEventDocId({ event: 'Purchase', params: { orderId: 'order_1', contentType: 'report' } }), 'Purchase_order_1');
  assert.equal(metaEventDocId({ event: 'Purchase', params: { subscriptionId: 'sub_1' } }), 'Purchase_sub_1');
  assert.equal(buildMetaEventDoc('u_1', { event: 'Purchase', params: { orderId: 'order_1', value: 299 } }).params.orderId, 'order_1');
});

test('an admin grant can unlock paid report types for as long as it lasts', () => {
  const granted = user({ status: 'active', source: 'admin_grant', unlockedReportTypes: ['compatibility', 'car'] });
  assert.equal(reportAccess(granted, report('compatibility')), 'open');
  assert.equal(reportAccess(granted, report('car')), 'open');
  assert.equal(reportAccess(granted, report('career')), 'purchase_required');
  assert.equal(canGenerate(granted, report('car')), true);
  // Grant ended → locked like everything else.
  const ended = user({ status: 'expired', source: 'admin_grant', currentPeriodEnd: Date.now() - DAY, unlockedReportTypes: ['car'] });
  assert.equal(reportAccess(ended, report('car')), 'subscription_required');
  assert.equal(reportAccessOf(true, report('future'), ['future']), 'open');
});

test('any report type can be a paid type (everything but the user pick)', () => {
  assert.deepEqual([...PAID_REPORT_TYPES], ['name', 'phone', 'birthdate', 'compatibility', 'career', 'future', 'car']);
});
