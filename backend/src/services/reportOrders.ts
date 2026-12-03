/**
 * One-time report purchases (Razorpay Orders).
 *
 *   app: POST /reports/:id/purchase ──► createReportCheckout ──► Razorpay order + reportOrders/{orderId}
 *   app: Razorpay Checkout (order_id) ──► POST /reports/:id/purchase/verify ──► settleReportOrder
 *   Razorpay webhook (payment.* / refund.* / order.paid) ───────────────────────► settleReportOrder
 *
 * settleReportOrder is the single writer of an order's outcome and of report.purchase. It is idempotent and
 * safe in any order, so the app's verify call and the webhook can both run it (the webhook is what completes
 * the purchase when the app is closed right after paying). On a captured payment the report is generated
 * straight away when the user is subscribed; otherwise it stays bought-but-locked until they subscribe again.
 */
import { db, refs } from '../db/firestore';
import { isStale, type ReportWithId } from '../db/repositories/reports';
import { startReport } from '../jobs/reportRunner';
import { HttpError } from '../lib/http';
import { logger } from '../lib/logger';
import { SCHEMA_VERSION, type PaymentSyncSource, type ReportDoc, type ReportOrderDoc, type UserDoc } from '../types';
import { mergeTransaction, transactionStatusOf, type RazorpayPaymentLike } from './billingRules';
import { isPremiumUser } from './entitlement';
import { issueInvoiceIfPaid } from './invoice';
import {
  captureRazorpayPayment,
  createRazorpayOrder,
  fetchOrderPayments,
  fetchRazorpayPayment,
  publicKeyId,
  refundRazorpayPayment,
} from './razorpay';
import {
  hasPurchase,
  isIncludedFor,
  REPORT_TYPE_LABELS,
  reportCheckoutState,
  reportAccess,
  reportOrderAction,
  reusableReportOrder,
  type ReportOrderAction,
} from './reportAccess';
import { getReportPricing } from './reportPricing';

export type ReportCheckoutState = ReturnType<typeof reportCheckoutState>;

export type ReportCheckoutSession = {
  keyId: string;
  orderId: string;
  amountInPaise: number;
  currency: 'INR';
  description: string;
  phone: string;
};

// ── Checkout ────────────────────────────────────────────────────────────────────

/**
 * Opens (or reuses) a Razorpay order for one report. Only a subscriber can buy, only report types that are
 * not included in the subscription, and only once per report.
 */
export const createReportCheckout = async (uid: string, user: UserDoc, reportId: string, report: ReportDoc): Promise<ReportCheckoutSession> => {
  if (!isPremiumUser(user)) {
    throw new HttpError(402, 'Start your Ankveda plan first — reports can be unlocked while your plan is active.', 'subscription_required');
  }
  if (isIncludedFor(user, report.type)) {
    throw new HttpError(400, 'This report is included in your plan.', 'report_included');
  }
  // Already bought, or unlocked by an admin grant: nothing to pay for.
  if (hasPurchase(report) || reportAccess(user, report) === 'open') {
    throw new HttpError(409, 'You have already unlocked this report.', 'already_purchased');
  }
  const pricing = await getReportPricing();
  if (!pricing.enabled) {
    throw new HttpError(503, 'Unlocking reports is not available right now. Please try again later.', 'report_purchase_unavailable');
  }

  const label = REPORT_TYPE_LABELS[report.type];
  const session = (orderId: string, amountInPaise: number): ReportCheckoutSession => ({
    keyId: publicKeyId(),
    orderId,
    amountInPaise,
    currency: 'INR',
    description: `${label} report`,
    phone: user.phone,
  });

  // Reuse the open order (double tap, checkout closed and reopened) while it is unpaid and the price is unchanged.
  if (report.pendingOrderId) {
    const open = (await refs.reportOrders().doc(report.pendingOrderId).get()).data() ?? null;
    if (open && open.userId === uid && open.reportId === reportId && reusableReportOrder(open, pricing.priceInPaise)) {
      return session(report.pendingOrderId, open.amountInPaise);
    }
  }

  const order = await createRazorpayOrder({
    amountInPaise: pricing.priceInPaise,
    receipt: `rpt_${reportId}`,
    notes: { uid, reportId, reportType: report.type, kind: 'report' },
  });
  await db.runTransaction(async (tx) => {
    const reportRef = refs.reports(uid).doc(reportId);
    const fresh = (await tx.get(reportRef)).data();
    if (!fresh) throw new HttpError(404, 'Report not found.', 'not_found');
    if (hasPurchase(fresh)) throw new HttpError(409, 'You have already unlocked this report.', 'already_purchased');
    const now = Date.now();
    const doc: ReportOrderDoc = {
      schemaVersion: SCHEMA_VERSION,
      userId: uid,
      reportId,
      reportType: fresh.type,
      amountInPaise: order.amountInPaise,
      currency: 'INR',
      status: 'created',
      paymentId: null,
      paidAt: null,
      refundedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    tx.create(refs.reportOrders().doc(order.id), doc);
    tx.set(reportRef, { ...fresh, pendingOrderId: order.id, updatedAt: now });
  });
  return session(order.id, order.amountInPaise);
};

// ── Settlement ─────────────────────────────────────────────────────────────────

type SettleResult = {
  action: ReportOrderAction;
  state: ReportCheckoutState;
  userId: string;
  report: ReportWithId | null;
};

/**
 * Applies a Razorpay payment to its report order. Returns null when the order is not a report order
 * (subscription payments also carry an order id). Throws when Razorpay must retry (webhook) — e.g. a
 * duplicate payment could not be refunded yet.
 */
export const settleReportOrder = async (
  orderId: string,
  payment: RazorpayPaymentLike,
  source: PaymentSyncSource,
): Promise<SettleResult | null> => {
  const orderRef = refs.reportOrders().doc(orderId);
  const known = (await orderRef.get()).data();
  if (!known) return null;
  if (payment.order_id && payment.order_id !== orderId) {
    logger.warn('Payment belongs to a different order', { paymentId: payment.id, orderId, paymentOrderId: payment.order_id });
    return null;
  }

  // Authorised but not captured (account without auto-capture): capture it first.
  let entity = payment;
  if (transactionStatusOf(entity) === 'authorized') {
    try {
      entity = (await captureRazorpayPayment(entity.id, entity.amount)) as unknown as RazorpayPaymentLike;
    } catch (error) {
      logger.warn('Report payment capture failed — re-reading it', { paymentId: payment.id, orderId, error });
      entity = (await fetchRazorpayPayment(entity.id)) as unknown as RazorpayPaymentLike;
    }
  }
  const paymentStatus = transactionStatusOf(entity);

  const outcome = await db.runTransaction(async (tx) => {
    const order = (await tx.get(orderRef)).data();
    if (!order) return null;
    const reportRef = refs.reports(order.userId).doc(order.reportId);
    const txRef = refs.transactions().doc(entity.id);
    const [reportSnap, userSnap, txSnap] = await Promise.all([tx.get(reportRef), tx.get(refs.user(order.userId)), tx.get(txRef)]);
    const report = reportSnap.data() ?? null;
    const user = userSnap.data();
    const action = reportOrderAction({ paymentId: entity.id, paymentStatus, order, report });
    const now = Date.now();

    // Every attempt that reached Razorpay is recorded (success, failure, refund) — same as subscription payments.
    if (paymentStatus !== 'created') {
      const existing = txSnap.data() ?? null;
      const data = mergeTransaction(existing, entity, {
        userId: order.userId,
        subscriptionId: null,
        planId: null,
        reportId: order.reportId,
        kind: 'report',
        source,
        expectedPriceInPaise: order.amountInPaise,
      });
      tx.set(txRef, {
        ...data,
        invoiceNumber: existing?.invoiceNumber,
        invoiceIssuedAt: existing?.invoiceIssuedAt,
        schemaVersion: SCHEMA_VERSION,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
    }

    let nextReport = report;
    let startGeneration = false;
    if (action === 'grant' && report) {
      tx.set(orderRef, { ...order, status: 'paid', paymentId: entity.id, paidAt: order.paidAt ?? now, updatedAt: now });
      nextReport = {
        ...report,
        purchase: { orderId, paymentId: entity.id, amountInPaise: entity.amount, paidAt: now, revokedAt: null },
        pendingOrderId: null,
        updatedAt: now,
      };
      // Generate now if the user is subscribed; a report that is already running or finished is left alone.
      const running = report.status === 'processing' && !isStale(report, now);
      if (user && isPremiumUser(user) && report.status !== 'complete' && !running) {
        nextReport = { ...nextReport, status: 'processing', stage: 'received', error: null, lockedUntil: null };
        startGeneration = true;
      }
      tx.set(reportRef, nextReport);
    } else if (action === 'failed') {
      tx.set(orderRef, { ...order, status: 'failed', paymentId: entity.id, updatedAt: now });
    } else if (action === 'revoke' && report?.purchase) {
      nextReport = { ...report, purchase: { ...report.purchase, revokedAt: now }, updatedAt: now };
      tx.set(reportRef, nextReport);
      tx.set(orderRef, { ...order, status: 'refunded', refundedAt: now, updatedAt: now });
    }
    return { action, order, report: nextReport, startGeneration };
  });
  if (!outcome) return null;

  if (outcome.action === 'refund') {
    // A second payment for a report that is already bought (or no longer exists): give the money back.
    // Throws on failure, so the webhook is retried by Razorpay.
    await refundRazorpayPayment(entity.id, { reason: 'duplicate_report_purchase', orderId });
    const now = Date.now();
    await orderRef.set({ status: 'duplicate_refunded', paymentId: entity.id, refundedAt: now, updatedAt: now }, { merge: true });
    logger.warn('Duplicate report payment refunded', { paymentId: entity.id, orderId, reportId: outcome.order.reportId });
  } else if (paymentStatus === 'captured' || paymentStatus === 'partially_refunded' || paymentStatus === 'refunded') {
    await issueInvoiceIfPaid(entity.id);
  }
  if (outcome.startGeneration) startReport(outcome.order.userId, outcome.order.reportId);

  return {
    action: outcome.action,
    // A payment refunded because its report no longer exists did not buy anything.
    state: outcome.action === 'refund' && !outcome.report ? 'failed' : reportCheckoutState(outcome.report, paymentStatus),
    userId: outcome.order.userId,
    report: outcome.report ? { id: outcome.order.reportId, ...outcome.report } : null,
  };
};

// ── Polling (app) ──────────────────────────────────────────────────────────────

const POLL_MIN_INTERVAL_MS = 2_000;
const lastPoll = new Map<string, { at: number; state: ReportCheckoutState }>();

/**
 * Fetches the order's payment(s) live from Razorpay and settles them (source 'polling').
 * `trustedPaymentId`: proven by the checkout signature. `hintPaymentId`: from the app, used only when
 * Razorpay says it belongs to this order. Neither: every payment attempt on the order.
 */
export const pollReportOrder = async (
  orderId: string,
  opts: { trustedPaymentId?: string; hintPaymentId?: string | null; force?: boolean },
): Promise<ReportCheckoutState> => {
  const cached = lastPoll.get(orderId);
  if (!opts.force && cached && Date.now() - cached.at < POLL_MIN_INTERVAL_MS) return cached.state;

  let payments: RazorpayPaymentLike[] = [];
  const paymentId = opts.trustedPaymentId ?? opts.hintPaymentId ?? null;
  if (paymentId) {
    const payment = (await fetchRazorpayPayment(paymentId)) as unknown as RazorpayPaymentLike;
    if (opts.trustedPaymentId || payment.order_id === orderId) payments = [payment];
    else logger.warn('Polled payment does not belong to this order', { paymentId, orderId });
  } else {
    payments = (await fetchOrderPayments(orderId)) as unknown as RazorpayPaymentLike[];
  }

  let state: ReportCheckoutState = 'pending';
  // Oldest first, so a failed attempt followed by a successful one ends confirmed.
  for (const payment of [...payments].sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))) {
    const result = await settleReportOrder(orderId, payment, 'polling');
    if (result && state !== 'confirmed') state = result.state;
  }
  if (lastPoll.size > 1_000) lastPoll.clear();
  lastPoll.set(orderId, { at: Date.now(), state });
  return state;
};
