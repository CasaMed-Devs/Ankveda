import { Router } from 'express';

import { plansRepo, termsOf } from '../db/repositories/billing';
import { handle } from '../lib/http';
import { getReportPricing, publicReportPricing } from '../services/reportPricing';
import type { PlanDoc, PublicPlan } from '../types';

export const toPublicPlan = (id: string, plan: PlanDoc): PublicPlan => ({ id, ...termsOf(plan) });

export const plansRouter = Router();

/**
 * The one plan shown on the paywall — chosen in the admin page ("featured") — and the one-time price of a
 * report that is not included in the plan (the paywall shows "other reports ₹X each").
 */
plansRouter.get(
  '/plans/featured',
  handle(async (_req, res) => {
    const [plan, reportPricing] = await Promise.all([plansRepo.featured(), getReportPricing()]);
    res.json({ plan: plan ? toPublicPlan(plan.id, plan) : null, reportPricing: publicReportPricing(reportPricing) });
  }),
);
