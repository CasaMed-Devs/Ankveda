/**
 * Price of a one-time report purchase (appConfig/reportPricing). One price for every report type that is
 * not included in the subscription. Edited in the admin dashboard (Paywall & Pricing); a change applies to
 * new checkouts only — an open order keeps the price it was created with.
 */
import { db, refs } from '../db/firestore';
import { HttpError } from '../lib/http';
import type { AdminActor, PublicReportPricing, ReportPricingDoc } from '../types';
import { audit } from './admin/audit';

export const DEFAULT_REPORT_PRICE_IN_PAISE = 29_900;
export const MIN_REPORT_PRICE_IN_PAISE = 100;
export const MAX_REPORT_PRICE_IN_PAISE = 10_000_000;

/** Stored settings, or the default (₹299, enabled) before an admin has saved any. */
export const getReportPricing = async (): Promise<ReportPricingDoc & { stored: boolean }> => {
  const stored = (await refs.reportPricing().get()).data();
  if (stored) return { ...stored, stored: true };
  return { priceInPaise: DEFAULT_REPORT_PRICE_IN_PAISE, enabled: true, updatedAt: 0, updatedBy: null, stored: false };
};

export const publicReportPricing = (p: Pick<ReportPricingDoc, 'priceInPaise' | 'enabled'>): PublicReportPricing => ({
  priceInPaise: p.priceInPaise,
  enabled: p.enabled,
});

export type ReportPricingInput = {
  /** Optimistic concurrency: the updatedAt the admin loaded (0 before the first save). */
  expectedUpdatedAt: number;
  priceInPaise: number;
  enabled: boolean;
};

export const updateReportPricing = async (input: ReportPricingInput, actor: AdminActor) => {
  if (!Number.isInteger(input.priceInPaise) || input.priceInPaise < MIN_REPORT_PRICE_IN_PAISE || input.priceInPaise > MAX_REPORT_PRICE_IN_PAISE) {
    throw new HttpError(400, 'The report price must be between ₹1 and ₹1,00,000.', 'validation');
  }
  const ref = refs.reportPricing();
  return db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() ?? null;
    if ((current?.updatedAt ?? 0) !== input.expectedUpdatedAt) {
      throw new HttpError(409, 'The report price was changed by someone else since you opened this page. Reload to see the latest value.', 'conflict');
    }
    const before = current
      ? { priceInPaise: current.priceInPaise, enabled: current.enabled }
      : { priceInPaise: DEFAULT_REPORT_PRICE_IN_PAISE, enabled: true };
    if (before.priceInPaise === input.priceInPaise && before.enabled === input.enabled && current) {
      throw new HttpError(400, 'Nothing changed.', 'validation');
    }
    const now = Date.now();
    const next: ReportPricingDoc = { priceInPaise: input.priceInPaise, enabled: input.enabled, updatedAt: now, updatedBy: actor };
    tx.set(ref, next);
    audit.inTx(tx, { action: 'pricing.report_update', actor, details: { before, after: { priceInPaise: next.priceInPaise, enabled: next.enabled } } }, now);
    return next;
  });
};
