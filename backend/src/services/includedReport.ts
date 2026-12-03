import type { IncludedReport, ReportType, UserDoc } from '../types';

/**
 * The report type included in a user's subscription (unlimited reports of it while subscribed).
 * Each account picks one type, once, right after "About you" — the pick is final (users.includedReport).
 * Accounts that subscribed before picking existed keep Name. Pure functions, no imports beyond types,
 * so entitlement (publicUser) and reportAccess can both use them.
 */
export const LEGACY_INCLUDED_TYPE: ReportType = 'name';

type PickFields = Pick<UserDoc, 'includedReport' | 'trialUsedAt' | 'entitlement'>;

/**
 * The account had a subscription (or trial, or admin grant) before report picking existed — it keeps Name.
 * `created` = a checkout was opened but never paid, so it does not count.
 */
export const isLegacySubscriber = (user: Pick<UserDoc, 'trialUsedAt' | 'entitlement'>) =>
  !!user.trialUsedAt || (!!user.entitlement && user.entitlement.status !== 'created');

/** The user's included report type, or null when they still have to pick one. */
export const includedTypeOf = (user: PickFields | null | undefined): ReportType | null => {
  if (!user) return null;
  return user.includedReport?.type ?? (isLegacySubscriber(user) ? LEGACY_INCLUDED_TYPE : null);
};

export const isIncludedFor = (user: PickFields | null | undefined, type: ReportType) => includedTypeOf(user) === type;

/**
 * When a subscription gives the account its FIRST access: the report the checkout was opened from decides the
 * included type (the user paid for that report, so it must open). Returns the new included report, or null to
 * keep what the user has:
 *  - paid before (trial used / any paid or granted entitlement) → null: the type is frozen once paid
 *  - no checkout report, or the same type as now → null: the onboarding pick stays
 *  - otherwise → the checkout report's type replaces the onboarding pick
 * `userBefore` is the user as it was before this activation.
 */
export const includedTypeOnActivation = (
  userBefore: PickFields,
  checkout: { type: ReportType; reportId: string } | null | undefined,
  now = Date.now(),
): IncludedReport | null => {
  if (!checkout || isLegacySubscriber(userBefore)) return null;
  if (includedTypeOf(userBefore) === checkout.type) return null;
  return { type: checkout.type, source: 'checkout', reportId: checkout.reportId, chosenAt: now };
};

/**
 * Picking the included report (POST /reports with pick): the first pick is final.
 *  set   — no pick yet: this type becomes the included one
 *  same  — already this type: fine (unlimited reports of it)
 *  final — a different type was picked before: refused
 */
export const pickDecision = (current: ReportType | null, requested: ReportType): 'set' | 'same' | 'final' =>
  current === null ? 'set' : current === requested ? 'same' : 'final';
