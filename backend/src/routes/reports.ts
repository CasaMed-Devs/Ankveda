import { Router } from 'express';
import { z } from 'zod';

import { refs } from '../db/firestore';
import { isStale, PickFinalError, reportsRepo } from '../db/repositories/reports';
import { ProfileIncompleteError } from '../db/repositories/users';
import { startReport } from '../jobs/reportRunner';
import { uidOf } from '../lib/auth';
import { handle, HttpError, parseBody } from '../lib/http';
import { dobSchema, nameSchema } from '../lib/validation';
import { verifyOrderSignature } from '../services/razorpay';
import { publicUser } from '../services/entitlement';
import { hasPurchase, REPORT_TYPE_LABELS, reportAccess } from '../services/reportAccess';
import { createReportCheckout, pollReportOrder, type ReportCheckoutState } from '../services/reportOrders';
import { oneReportPerKey } from '../services/reportIdentity';
import { getReportPricing } from '../services/reportPricing';
import { REPORT_TYPES, type ReportDoc, type ReportInput, type ReportType, type UserDoc } from '../types';
import { loadUser, requireProfile } from './me';

const MAX_REPORTS_PER_DAY = 30;

const phone = z.string().regex(/^\d{10}$/, 'Enter 10 digits, without the country code.');
const carNumber = z
  .string()
  .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, ''))
  .pipe(z.string().min(4, 'Enter the vehicle number, e.g. MH12AB1234.').max(12));

/** Required fields per report type (mirrors app/src/lib/report-types.ts). */
const INPUT_SCHEMAS: Record<ReportType, z.ZodType<ReportInput>> = {
  name: z.object({ fullName: nameSchema, dob: dobSchema }),
  phone: z.object({ phone, dob: dobSchema }),
  birthdate: z.object({ dob: dobSchema }),
  compatibility: z.object({ fullName: nameSchema, dob: dobSchema, partnerName: nameSchema, partnerDob: dobSchema }),
  career: z.object({ fullName: nameSchema, dob: dobSchema, careerFocus: z.string().trim().max(120).optional() }),
  future: z.object({ dob: dobSchema, period: z.enum(['3m', '6m', '12m']).default('12m') }),
  car: z.object({ carNumber, dob: dobSchema }),
};

/**
 * API shape. `access` says whether the user can read / generate the report now (services/reportAccess);
 * content is sent only when access is open, so a lapsed subscription hides even finished and bought reports.
 * `priceInPaise` is the current one-time price, sent only when the report has to be bought (and buying is on).
 * A report stuck in processing is shown as failed so the app offers a retry.
 */
const toPublic = (id: string, r: ReportDoc, user: UserDoc | null, priceInPaise: number | null) => {
  const status = isStale(r) ? 'failed' : r.status;
  const access = reportAccess(user, r);
  return {
    id,
    type: r.type,
    status,
    stage: status === 'failed' ? 'received' : r.stage,
    input: r.input,
    content: status === 'complete' && access === 'open' ? (r.content ?? undefined) : undefined,
    saved: r.saved,
    createdAt: r.createdAt,
    error: status === 'failed' ? (r.error ?? 'We could not finish your report. Please try again.') : undefined,
    access,
    purchased: hasPurchase(r),
    priceInPaise: access === 'purchase_required' && priceInPaise !== null ? priceInPaise : undefined,
  };
};

/** The current one-time price, or null when buying reports is switched off in the admin dashboard. */
const currentPrice = async () => {
  const pricing = await getReportPricing();
  return pricing.enabled ? pricing.priceInPaise : null;
};

const loadOwnReport = async (userId: string, reportId: string) => {
  const report = await reportsRepo.get(userId, reportId);
  if (!report) throw new HttpError(404, 'Report not found.', 'not_found');
  return report;
};

/** The 402 the app routes on when a report cannot be read / generated. */
const assertReadable = (user: UserDoc, report: ReportDoc) => {
  const access = reportAccess(user, report);
  if (access === 'subscription_required') {
    throw new HttpError(402, 'Start your Ankveda plan to read this report.', 'subscription_required');
  }
  if (access === 'purchase_required') throw new HttpError(402, 'Unlock this report to read it.', 'purchase_required');
};

export const reportsRouter = Router();

/**
 * Creates a report. It starts generating immediately when the user can read it (subscribed, and the type is
 * included in the plan); otherwise it is created locked — a preview for non-subscribers, or waiting for a
 * one-time purchase.
 */
reportsRouter.post(
  '/reports',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const { type, input: rawInput, pick } = parseBody(
      z.object({ type: z.enum(REPORT_TYPES), input: z.record(z.string(), z.unknown()), pick: z.boolean().optional() }),
      req.body,
    );
    const input = parseBody(INPUT_SCHEMAS[type], rawInput);

    if ((await reportsRepo.countSince(uid, Date.now() - 86_400_000)) >= MAX_REPORTS_PER_DAY) {
      throw new HttpError(429, 'You have created many reports today. Please try again tomorrow.', 'rate_limited');
    }

    requireProfile(await loadUser(uid));
    // `pick`: the "pick your report" step after About you — this type becomes the one included in the plan
    // (final). Without it (any later report, or an older app) the report is simply created; it opens if the
    // type is included or bought.
    let created: Awaited<ReturnType<typeof reportsRepo.createWithPick>>;
    try {
      created = await reportsRepo.createWithPick(uid, { type, input, pick: pick === true });
    } catch (error) {
      if (error instanceof PickFinalError) {
        throw new HttpError(
          409,
          `Your plan already includes ${REPORT_TYPE_LABELS[error.current]} reports. Other reports can be unlocked one by one.`,
          'pick_final',
        );
      }
      if (error instanceof ProfileIncompleteError) throw new HttpError(409, 'Please add your name and date of birth first.', 'profile_incomplete');
      throw error;
    }
    const { report, user, reused } = created;
    // Only a report waiting to start is started — a reused one that is generating or finished is left alone
    // (claim() makes a second start of the same report a no-op anyway).
    if (report.status === 'processing' && report.stage === 'received') startReport(uid, report.id);
    res.status(reused ? 200 : 201).json({ report: toPublic(report.id, report, user, await currentPrice()), user: publicUser(uid, user) });
  }),
);

reportsRouter.get(
  '/reports',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const [reports, user, price] = await Promise.all([reportsRepo.list(uid, 100), loadUser(uid), currentPrice()]);
    // One report per set of identical details: copies made before reports were reused are hidden from the
    // list (kept in the database, still open by id) — the finished / bought / saved copy is the one shown.
    const shown = oneReportPerKey(reports).slice(0, 50);
    res.json({ reports: shown.map((r) => toPublic(r.id, r, user, price)) });
  }),
);

reportsRouter.get(
  '/reports/:id',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const id = String(req.params.id);
    const [report, user, price] = await Promise.all([loadOwnReport(uid, id), loadUser(uid), currentPrice()]);
    res.json({ report: toPublic(id, report, user, price) });
  }),
);

/** Starts (or retries) generation. Needs an active subscription, plus a purchase for paid report types. */
reportsRouter.post(
  '/reports/:id/generate',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const id = String(req.params.id);
    const [existing, user, price] = await Promise.all([loadOwnReport(uid, id), loadUser(uid), currentPrice()]);
    assertReadable(user, existing);
    if (existing.status === 'complete') {
      res.json({ report: toPublic(id, existing, user, price) });
      return;
    }
    const queued = await reportsRepo.queue(uid, id);
    if (!queued) throw new HttpError(404, 'Report not found.', 'not_found');
    if (queued.status === 'processing' && queued.stage === 'received') startReport(uid, id);
    res.json({ report: toPublic(id, queued, user, price) });
  }),
);

reportsRouter.post(
  '/reports/:id/save',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const id = String(req.params.id);
    const { saved } = parseBody(z.object({ saved: z.boolean() }), req.body);
    const [report, user, price] = await Promise.all([loadOwnReport(uid, id), loadUser(uid), currentPrice()]);
    await reportsRepo.patch(uid, id, { saved });
    res.json({ report: toPublic(id, { ...report, saved }, user, price) });
  }),
);

// ── One-time purchase ───────────────────────────────────────────────────────────

/** Opens Razorpay Checkout for one report (subscribers only). Reuses the open order on a repeat tap. */
reportsRouter.post(
  '/reports/:id/purchase',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const id = String(req.params.id);
    const [report, user] = await Promise.all([loadOwnReport(uid, id), loadUser(uid)]);
    res.json(await createReportCheckout(uid, user, id, report));
  }),
);

const orderIdSchema = z.string().regex(/^order_[A-Za-z0-9]+$/);
const paymentIdSchema = z.string().regex(/^pay_[A-Za-z0-9]+$/);

/** The order must be this user's order for this report. */
const assertOwnOrder = async (uid: string, reportId: string, orderId: string) => {
  const order = (await refs.reportOrders().doc(orderId).get()).data();
  if (!order || order.userId !== uid || order.reportId !== reportId) throw new HttpError(404, 'Order not found.', 'not_found');
};

const purchaseResult = async (uid: string, id: string, state: ReportCheckoutState) => {
  const [report, user, price] = await Promise.all([loadOwnReport(uid, id), loadUser(uid), currentPrice()]);
  return { state, report: toPublic(id, report, user, price) };
};

/**
 * Called by the app as soon as Razorpay Checkout returns success. Checks the checkout signature, then settles
 * the payment. `state: 'pending'` tells the app to keep polling GET /reports/:id/purchase/status.
 */
reportsRouter.post(
  '/reports/:id/purchase/verify',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const id = String(req.params.id);
    const { orderId, paymentId, signature } = parseBody(
      z.object({ orderId: orderIdSchema, paymentId: paymentIdSchema, signature: z.string().min(10) }),
      req.body,
    );
    if (!verifyOrderSignature(paymentId, orderId, signature)) {
      throw new HttpError(400, 'Payment could not be verified.', 'bad_signature');
    }
    await assertOwnOrder(uid, id, orderId);
    const state = await pollReportOrder(orderId, { trustedPaymentId: paymentId, force: true });
    res.json(await purchaseResult(uid, id, state));
  }),
);

/** Polling fallback (Checkout closed / errored, or verify still pending). Throttled per order. */
reportsRouter.get(
  '/reports/:id/purchase/status',
  handle(async (req, res) => {
    const uid = uidOf(req);
    const id = String(req.params.id);
    const orderId = orderIdSchema.safeParse(req.query.orderId);
    if (!orderId.success) throw new HttpError(400, 'Missing order id.', 'validation');
    const paymentId = paymentIdSchema.safeParse(req.query.paymentId);
    await assertOwnOrder(uid, id, orderId.data);
    const state = await pollReportOrder(orderId.data, { hintPaymentId: paymentId.success ? paymentId.data : null });
    res.json(await purchaseResult(uid, id, state));
  }),
);
