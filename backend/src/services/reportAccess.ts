import { REPORT_TYPES, type ReportAccess, type ReportDoc, type ReportOrderDoc, type ReportType, type TransactionStatus, type UserDoc } from '../types';
import { isPremiumUser } from './entitlement';
import { includedTypeOf } from './includedReport';

/**
 * Access model
 *  - Subscription (trial or monthly) = chat, daily guidance, the Home birth number and UNLIMITED reports of
 *    the user's INCLUDED report type — the one type they picked right after "About you" (users.includedReport).
 *    The pick is final. Accounts that subscribed before picking existed keep Name (LEGACY_INCLUDED_TYPE).
 *  - Every other report type is a one-time purchase per report, and can only be bought while subscribed.
 *  - Without an active subscription EVERY report is locked — included and purchased ones too. Purchases are
 *    kept, so they open again as soon as the user subscribes again.
 * Pure functions (no Firestore) so the rules are unit-tested; access is computed on every read, never stored.
 */
export { includedTypeOf, includedTypeOnActivation, isIncludedFor, isLegacySubscriber, LEGACY_INCLUDED_TYPE, pickDecision } from './includedReport';

/** Report types that can be a one-time purchase (and that an admin grant can unlock): any type but the user's. */
export const PAID_REPORT_TYPES: readonly ReportType[] = REPORT_TYPES;

/** The report was bought and the payment was not fully refunded. */
export const hasPurchase = (report: Pick<ReportDoc, 'purchase'>) => !!report.purchase && !report.purchase.revokedAt;

/**
 * `grantUnlocked`: paid types unlocked by the admin grant that gives the current access — they open like
 * included types while the grant lasts (and lock again with everything else when it ends).
 */
export const reportAccessOf = (
  subscribed: boolean,
  report: Pick<ReportDoc, 'type' | 'purchase'>,
  grantUnlocked: readonly ReportType[] = [],
  includedType: ReportType | null = null,
): ReportAccess => {
  if (!subscribed) return 'subscription_required';
  return report.type === includedType || grantUnlocked.includes(report.type) || hasPurchase(report) ? 'open' : 'purchase_required';
};

export const reportAccess = (user: UserDoc | null | undefined, report: Pick<ReportDoc, 'type' | 'purchase'>): ReportAccess =>
  reportAccessOf(!!user && isPremiumUser(user), report, user?.entitlement?.unlockedReportTypes ?? [], includedTypeOf(user));

/** Generation may start only when the report is readable. */
export const canGenerate = (user: UserDoc | null | undefined, report: Pick<ReportDoc, 'type' | 'purchase'>) =>
  reportAccess(user, report) === 'open';

// ── One-time purchase settlement ────────────────────────────────────────────────

/**
 * What to do with a Razorpay payment for a report order (called by the app's verify / status calls and by
 * the webhook, in any order, any number of times):
 *  pending        — not paid yet
 *  capture        — authorised but not captured (account without auto-capture): capture it, then settle again
 *  grant          — captured: the report is bought with this payment
 *  already_granted— this payment already bought the report (repeat delivery)
 *  refund         — captured, but the report was already bought by ANOTHER payment (double payment from two
 *                   devices / taps) or no longer exists (account deleted): refund it
 *  failed         — the attempt failed; the report stays buyable
 *  revoke         — the payment that bought the report was fully refunded: the report needs buying again
 *  record_only    — nothing changes for the report (partial refund, failure after success, …)
 */
export type ReportOrderAction = 'pending' | 'capture' | 'grant' | 'already_granted' | 'refund' | 'failed' | 'revoke' | 'record_only';

export const reportOrderAction = (args: {
  paymentId: string;
  paymentStatus: TransactionStatus;
  order: Pick<ReportOrderDoc, 'status' | 'paymentId'>;
  report: Pick<ReportDoc, 'purchase'> | null;
}): ReportOrderAction => {
  const { paymentId, paymentStatus, order, report } = args;
  const purchase = report?.purchase ?? null;
  const boughtWithThis = !!purchase && purchase.paymentId === paymentId;
  switch (paymentStatus) {
    case 'created':
      return 'pending';
    case 'authorized':
      return 'capture';
    case 'captured':
      if (order.status === 'duplicate_refunded' && order.paymentId === paymentId) return 'record_only';
      if (!report) return 'refund';
      if (boughtWithThis) return purchase.revokedAt ? 'record_only' : 'already_granted';
      if (hasPurchase(report)) return 'refund';
      return 'grant';
    case 'failed':
      return order.status === 'created' ? 'failed' : 'record_only';
    case 'refunded':
      return boughtWithThis && !purchase.revokedAt ? 'revoke' : 'record_only';
    case 'partially_refunded':
      return 'record_only';
  }
};

/** Checkout outcome shown to the app after verify / status. */
export const reportCheckoutState = (report: Pick<ReportDoc, 'purchase'> | null, paymentStatus: TransactionStatus | null) => {
  if (report && hasPurchase(report)) return 'confirmed' as const;
  if (paymentStatus === 'failed' || paymentStatus === 'refunded') return 'failed' as const;
  return 'pending' as const;
};

/** An open order can be reused for a new checkout while unpaid and still at the current price. */
export const reusableReportOrder = (order: Pick<ReportOrderDoc, 'status' | 'amountInPaise'> | null, priceInPaise: number) =>
  !!order && (order.status === 'created' || order.status === 'failed') && order.amountInPaise === priceInPaise;

/** Display names (mirrors app/src/lib/report-types.ts titles) — Razorpay description and invoices. */
export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  name: 'Name numerology',
  phone: 'Phone number',
  birthdate: 'Birth date',
  compatibility: 'Compatibility',
  career: 'Career',
  future: 'Future',
  car: 'Car number',
};
