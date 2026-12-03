import { refs } from '../../db/firestore';
import { subscriptionsRepo, transactionsRepo } from '../../db/repositories/billing';
import { HttpError } from '../../lib/http';
import type { ReportDoc, ReportType } from '../../types';
import { hasPurchase, includedTypeOf } from '../reportAccess';
import { getDeletionJob } from './deletion';
import { auditRow, planNames, planOf, subscriptionRow, transactionRow, userRow } from './lists';

/** Everything the user drawer shows, in a handful of bounded reads. */
export const getUserDetail = async (userId: string) => {
  // Active account, or the snapshot of one the user deleted from the app (all its data is kept).
  const [active, deletedSnap] = await Promise.all([refs.user(userId).get(), refs.deletedAccounts().doc(userId).get()]);
  const deletedAccount = deletedSnap.data();
  const user = active.data() ?? deletedAccount;
  if (!user) {
    const job = await getDeletionJob(userId);
    if (job) {
      const status = job.status === 'completed' ? 'was permanently deleted' : `deletion ${job.status} (${job.lastError ?? 'in progress'})`;
      throw new HttpError(404, `This user ${status}.`, 'user_deleted');
    }
    throw new HttpError(404, 'User not found.', 'not_found');
  }

  const [subscriptions, transactions, auditSnap, reportCount, plans, deletion] = await Promise.all([
    subscriptionsRepo.listByUser(userId, 20),
    transactionsRepo.listByUser(userId, 50),
    refs.adminAuditLog().where('targetUserId', '==', userId).orderBy('createdAt', 'desc').limit(20).get(),
    refs.reports(userId).count().get().then((s) => s.data().count),
    planNames(),
    getDeletionJob(userId),
  ]);

  // Reports per type, and how many of the paid types are still locked (not bought) — shown when granting.
  const reportSnap = await refs.reports(userId).select('type', 'purchase').orderBy('createdAt', 'desc').limit(300).get();
  const includedType = includedTypeOf(user);
  const reportsByType: Partial<Record<ReportType, { total: number; locked: number }>> = {};
  for (const d of reportSnap.docs) {
    const r = d.data() as Pick<ReportDoc, 'type' | 'purchase'>;
    const entry = (reportsByType[r.type] ??= { total: 0, locked: 0 });
    entry.total += 1;
    if (r.type !== includedType && !hasPurchase(r)) entry.locked += 1;
  }

  const current = user.entitlement?.subscriptionId ? subscriptions.find((s) => s.id === user.entitlement?.subscriptionId) : undefined;
  const events = current ? await subscriptionsRepo.events(current.id, 30) : [];
  const identity = { name: user.profile?.fullName ?? null, phone: user.phone };

  return {
    user: {
      ...userRow(userId, user, current),
      countryCode: user.countryCode,
      profileCompletedAt: user.profileCompletedAt,
      deletedByUser: deletedAccount && !active.exists ? { at: deletedAccount.deletedAt, billingCancelled: deletedAccount.billingCancelled.length } : null,
      numbers: user.profile?.numbers ?? null,
      updatedAt: user.updatedAt,
      reportCount,
      reportsByType,
      /** Paid report types unlocked by the current grant. */
      unlockedReportTypes: user.entitlement?.unlockedReportTypes ?? [],
      /** The report type included in the plan (picked by the user, or Name for legacy subscribers); null = not picked. */
      includedReport: includedType
        ? {
            type: includedType,
            source: user.includedReport?.source ?? ('legacy' as const),
            chosenAt: user.includedReport?.chosenAt ?? null,
            reportId: user.includedReport?.reportId ?? null,
          }
        : null,
    },
    currentSubscription: current ? { ...subscriptionRow(current.id, current, identity), events } : null,
    subscriptions: subscriptions.map((s) => subscriptionRow(s.id, s, identity)),
    transactions: transactions.map((t) => transactionRow(t.id, t, identity, planOf(plans, t.planId))),
    audit: auditSnap.docs.map((d) => auditRow(d.id, d.data())),
    deletion: deletion && deletion.status !== 'completed' ? { status: deletion.status, lastError: deletion.lastError, steps: deletion.steps } : null,
  };
};
