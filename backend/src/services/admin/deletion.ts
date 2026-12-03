/**
 * Permanent user deletion — a resumable job in userDeletions/{userId}.
 *
 * Steps (each idempotent; finished steps are recorded, so a retry resumes where it stopped):
 *   1. cancelRazorpay — cancel every still-billable Razorpay subscription immediately. "created" ones
 *                       (checkout never authorised) can't charge and never block. If billing cannot be
 *                       stopped (no keys, Razorpay error, a subscription made with the other environment's
 *                       keys) the job stops here and NOTHING is deleted — unless the admin retries with
 *                       `force`, which deletes anyway and records the subscription ids in the audit log.
 *   2. transactions   — delete the user's payment records and one-time report orders (batched).
 *   3. subscriptions  — recursiveDelete each subscription (removes its events subcollection too).
 *   4. userData       — recursiveDelete users/{id}: profile, reports, chatMessages, dailyGuidance.
 *                       (Firestore never deletes subcollections with their parent — recursiveDelete does.)
 *   5. otp            — the phone-keyed login challenge.
 *
 * App users have no Firebase Auth account (phone OTP + backend JWT) and no Cloud Storage files, so there
 * is nothing else to remove. The audit entry keeps only the opaque user id and counts — no name or phone.
 */
import { refs, db } from '../../db/firestore';
import { forgetUser } from '../../lib/auth';
import { HttpError } from '../../lib/http';
import { logger } from '../../lib/logger';
import type { AdminActor, SubscriptionStatus, UserDeletionDoc, UserDeletionStep } from '../../types';
import { accessBucketOf } from '../billingRules';
import { cancelRazorpaySubscription, fetchRazorpaySubscription, razorpayConfigured } from '../razorpay';
import { audit } from './audit';
import { REVENUE_STATUSES } from './stats';

const BILLABLE: SubscriptionStatus[] = ['created', 'authenticated', 'active', 'pending', 'halted'];
const STEPS: UserDeletionStep[] = ['cancelRazorpay', 'transactions', 'subscriptions', 'userData', 'otp'];
const STALE_RUN_MS = 2 * 60_000;

const jobRef = (userId: string) => refs.userDeletions().doc(userId);

const stepError = (step: UserDeletionStep, error: unknown) => {
  const reason = (error as { error?: { description?: string } }).error?.description ?? (error as Error).message ?? String(error);
  return `${step}: ${reason}`;
};

/** Thrown when Razorpay billing could not be confirmed stopped; the admin may retry with force. */
class BillingNotStopped extends Error {}

const runStep = async (userId: string, job: UserDeletionDoc, actor: AdminActor, step: UserDeletionStep, opts: DeleteOptions) => {
  switch (step) {
    case 'cancelRazorpay': {
      const subs = await refs.subscriptions().where('userId', '==', userId).get();
      const billable = subs.docs.filter((d) => (d.data().source ?? 'razorpay') === 'razorpay' && BILLABLE.includes(d.data().status));
      if (!billable.length) return;

      if (!razorpayConfigured()) {
        if (opts.force) {
          job.billingNotStopped = billable.map((d) => d.id);
          return;
        }
        throw new BillingNotStopped('Razorpay keys are not configured on this server, so billing cannot be stopped');
      }

      const notStopped: string[] = [];
      const reasons: string[] = [];
      for (const doc of billable) {
        try {
          await cancelRazorpaySubscription(doc.id, false);
        } catch (error) {
          // Already cancelled / completed / expired in Razorpay → fine.
          // "created" = checkout opened but never authorised: no mandate, Razorpay can never charge it.
          const latest = await fetchRazorpaySubscription(doc.id).catch(() => null);
          const status = latest?.status as SubscriptionStatus | undefined;
          if (status && (status === 'created' || !BILLABLE.includes(status))) continue;
          notStopped.push(doc.id);
          reasons.push(
            latest
              ? `${doc.id} is still ${status}`
              : // Typically a subscription made with the other environment's keys (test vs live).
                `${doc.id}: ${stepError(step, error).replace(`${step}: `, '')}`,
          );
        }
      }
      if (notStopped.length) {
        if (!opts.force) throw new BillingNotStopped(`could not cancel Razorpay subscription ${reasons.join('; ')}`);
        job.billingNotStopped = notStopped;
        logger.warn('User deletion forced past Razorpay cancellation', { userId, subscriptionIds: notStopped });
      }
      return;
    }
    case 'transactions': {
      // One-time report orders (no money data beyond what the transactions hold).
      for (;;) {
        const orders = await refs.reportOrders().where('userId', '==', userId).limit(400).get();
        if (orders.empty) break;
        const batch = db.batch();
        for (const d of orders.docs) batch.delete(d.ref);
        await batch.commit();
      }
      // Batches of 400; counts are saved after each batch so a retry keeps the totals.
      for (;;) {
        const snap = await refs.transactions().where('userId', '==', userId).limit(400).get();
        if (snap.empty) return;
        const batch = db.batch();
        let paise = 0;
        for (const d of snap.docs) {
          const t = d.data();
          if (REVENUE_STATUSES.includes(t.status)) paise += t.amountInPaise - (t.refundedAmountInPaise ?? 0);
          batch.delete(d.ref);
        }
        job.deleted.transactions += snap.size;
        job.deleted.paymentsInPaise += paise;
        batch.set(jobRef(userId), { ...job, updatedAt: Date.now() });
        await batch.commit();
      }
    }
    case 'subscriptions': {
      const subs = await refs.subscriptions().where('userId', '==', userId).get();
      for (const d of subs.docs) await db.recursiveDelete(d.ref);
      job.deleted.subscriptions += subs.size;
      return;
    }
    case 'userData':
      // Works for soft-deleted accounts too: the parent doc is gone but its subcollections remain.
      // Delete the profile doc first: the app's session is rejected from then on, so an in-flight request
      // can't write chat / reports back while the subcollections are being removed.
      forgetUser(userId);
      await refs.user(userId).delete();
      await db.recursiveDelete(refs.user(userId));
      await refs.deletedAccounts().doc(userId).delete();
      return;
    case 'otp':
      if (job.phone) {
        await refs.otpChallenges().doc(job.phone).delete();
        // Free the number only if it still points at this account (it may already have a new one).
        const mappingRef = refs.phoneAccounts().doc(job.phone);
        if ((await mappingRef.get()).data()?.userId === userId) await mappingRef.delete();
      }
      return;
  }
};

export const getDeletionJob = async (userId: string) => (await jobRef(userId).get()).data() ?? null;

export type DeleteOptions = {
  /** Delete even when Razorpay billing can't be confirmed stopped (the admin cancels it in the dashboard). */
  force?: boolean;
};

export const deleteUser = async (userId: string, actor: AdminActor, opts: DeleteOptions = {}) => {
  const now = Date.now();
  // An active account, or one the user already deleted from the app (snapshot in deletedAccounts).
  const [user, existing] = await Promise.all([
    refs.user(userId).get().then(async (s) => s.data() ?? (await refs.deletedAccounts().doc(userId).get()).data()),
    getDeletionJob(userId),
  ]);
  // A completed job only means "already gone" if the account is still gone. The same id can come back
  // (the phone-derived legacy id is reused when that number logs in again), and then a fresh deletion
  // must run — returning the old job would report success while deleting nothing.
  const recreated = existing?.status === 'completed' && !!user;
  if (existing?.status === 'completed' && !recreated) return existing;
  if (!user && !existing) throw new HttpError(404, 'User not found.', 'not_found');
  if (existing?.status === 'running' && now - existing.updatedAt < STALE_RUN_MS) {
    throw new HttpError(409, 'This user is already being deleted. Refresh in a moment.', 'deletion_running');
  }

  const resume = existing && !recreated;
  const job: UserDeletionDoc = resume
    ? { ...existing, status: 'running', lastError: null, updatedAt: now }
    : {
        status: 'running',
        steps: {},
        requestedBy: actor,
        phone: user?.phone ?? null,
        deleted: { subscriptions: 0, transactions: 0, paymentsInPaise: 0 },
        lastError: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
  const accessAtDeletion = user ? accessBucketOf(user.entitlement) : null;
  await jobRef(userId).set(job);

  for (const step of STEPS) {
    if (job.steps[step]) continue;
    try {
      await runStep(userId, job, actor, step, opts);
      job.steps[step] = Date.now();
      job.updatedAt = Date.now();
      await jobRef(userId).set(job);
    } catch (error) {
      job.status = 'failed';
      job.lastError = stepError(step, error);
      job.updatedAt = Date.now();
      await jobRef(userId).set(job);
      logger.error('User deletion stopped', { userId, step, error });
      if (error instanceof BillingNotStopped) {
        throw new HttpError(
          409,
          `Nothing was deleted — ${error.message}. Cancel it in the Razorpay dashboard, then delete anyway.`,
          'billing_not_stopped',
        );
      }
      throw new HttpError(502, `Deletion stopped at "${step}" — ${job.lastError}. Retry to resume from this step.`, 'deletion_failed');
    }
  }

  const completed: UserDeletionDoc = { ...job, status: 'completed', phone: null, completedAt: Date.now(), updatedAt: Date.now() };
  await jobRef(userId).set(completed);
  await audit.write({
    action: 'user.delete',
    actor,
    targetUserId: userId,
    details: {
      // No personal data: counts only, so revenue changes can be reconciled.
      accessAtDeletion,
      deletedSubscriptions: completed.deleted.subscriptions,
      deletedTransactions: completed.deleted.transactions,
      deletedPaymentsInPaise: completed.deleted.paymentsInPaise,
      resumed: !!resume,
      recreatedAfterEarlierDeletion: recreated,
      // Razorpay subscription ids the admin chose to delete past (cancel them in the Razorpay dashboard).
      billingNotStopped: completed.billingNotStopped ?? [],
    },
  });
  // Cached headline figures and daily charts include this user's signup and payments — drop them so the
  // next dashboard load recomputes without the user (one small doc per month; rebuilt on demand).
  await refs.adminStats().doc('overview').delete().catch(() => undefined);
  await refs
    .adminDailyStats()
    .listDocuments()
    .then((docs) => Promise.all(docs.map((d) => d.delete())))
    .catch((error) => logger.warn('Could not clear cached daily stats after deletion', { userId, error }));
  return completed;
};
