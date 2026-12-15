import { SCHEMA_VERSION, type IncludedReport, type ReportDoc, type ReportInput, type ReportType, type UserDoc } from '../../types';
import { canGenerate, includedTypeOf, pickDecision } from '../../services/reportAccess';
import { neverGenerated, pickExisting, reuseTransition, STALE_PROCESSING_MS } from '../../services/reportIdentity';
import { db, refs } from '../firestore';
import { isProfileComplete, ProfileIncompleteError } from './users';

/** A different report type was already picked as the included one (the pick is final). */
export class PickFinalError extends Error {
  constructor(readonly current: ReportType) {
    super('Your included report type is already chosen.');
  }
}

const LOCK_MS = 5 * 60_000;
export { STALE_PROCESSING_MS };

export const isStale = (report: ReportDoc, now = Date.now()) =>
  report.status === 'processing' && now - report.updatedAt > STALE_PROCESSING_MS;

export type ReportWithId = ReportDoc & { id: string };

export const reportsRepo = {
  /**
   * Creates a report and, with `pick`, makes its type the user's included report type — in one transaction,
   * so two devices (or a double tap) can never pick two different types. The first pick is final: picking a
   * different type later throws PickFinalError. Whether the report starts generating is decided with the
   * pick applied (a subscriber picking now can read it straight away).
   *
   * One report per type: if the user already has a report of this type, that report is returned instead
   * (`reused`) and no new one is created (services/reportIdentity). A generated report is returned as it is
   * (never generated again); one not generated yet takes the details just entered, and starts generating if
   * the user can read it now.
   */
  createWithPick: (
    userId: string,
    args: { type: ReportType; input: ReportInput; pick: boolean },
  ): Promise<{ report: ReportWithId; user: UserDoc; reused: boolean }> =>
    db.runTransaction(async (tx) => {
      const userRef = refs.user(userId);
      const user = (await tx.get(userRef)).data();
      if (!user || !isProfileComplete(user)) throw new ProfileIncompleteError();
      const now = Date.now();

      // One report per type: the user already has a report of this type → reuse it, never create another.
      // (Accounts with several of one type from before this rule: the finished / bought / saved one is used.)
      const sameType = await tx.get(refs.reports(userId).where('type', '==', args.type));
      const existing = pickExisting(sameType.docs.map((d) => ({ id: d.id, report: d.data() })), now);
      const ref = existing ? refs.reports(userId).doc(existing.id) : refs.reports(userId).doc();

      let nextUser: UserDoc = user;
      if (args.pick) {
        const current = includedTypeOf(user);
        const decision = pickDecision(current, args.type);
        if (decision === 'final') throw new PickFinalError(current!);
        if (decision === 'set') {
          const includedReport: IncludedReport = { type: args.type, source: 'user_pick', reportId: ref.id, chosenAt: now };
          nextUser = { ...user, includedReport, updatedAt: now };
          tx.set(userRef, { includedReport, updatedAt: now }, { merge: true });
        }
      }

      // Always write the user doc: two concurrent requests for the same report (double tap, two devices) then
      // conflict and run one after the other, so the second finds the report the first created.
      if (nextUser === user) tx.set(userRef, { updatedAt: now }, { merge: true });

      if (existing) {
        const report = existing.report;
        const transition = reuseTransition(report, canGenerate(nextUser, report), now);
        // Not generated yet: it is made with the details just entered. A generated report never changes.
        const takeNewDetails = neverGenerated(report, now);
        if (transition === 'keep' && !takeNewDetails) return { report: { id: ref.id, ...report }, user: nextUser, reused: true };
        const next: ReportDoc = {
          ...report,
          ...(takeNewDetails ? { input: args.input, profileSnapshot: { fullName: user.profile.fullName, dob: user.profile.dob } } : {}),
          ...(transition === 'keep'
            ? {}
            : { status: transition === 'start' ? ('processing' as const) : ('locked' as const), stage: 'received' as const, error: null, lockedUntil: null }),
          updatedAt: now,
        };
        tx.set(ref, next);
        return { report: { id: ref.id, ...next }, user: nextUser, reused: true };
      }

      const doc: ReportDoc = {
        schemaVersion: SCHEMA_VERSION,
        userId,
        type: args.type,
        status: canGenerate(nextUser, { type: args.type, purchase: null }) ? 'processing' : 'locked',
        stage: 'received',
        input: args.input,
        profileSnapshot: { fullName: user.profile.fullName, dob: user.profile.dob },
        content: null,
        saved: false,
        error: null,
        attempts: 0,
        lockedUntil: null,
        generator: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      tx.create(ref, doc);
      return { report: { id: ref.id, ...doc }, user: nextUser, reused: false };
    }),

  /**
   * Locked reports of one type, newest first — the ones to generate when the subscription that includes
   * this type becomes active.
   */
  listLockedOfType: async (userId: string, type: ReportType, limit: number): Promise<ReportWithId[]> => {
    // Filtered in memory (no composite index needed): users have few reports, and the newest are enough.
    const snap = await refs.reports(userId).orderBy('createdAt', 'desc').limit(50).get();
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => r.type === type && r.status === 'locked')
      .slice(0, limit);
  },

  get: async (userId: string, reportId: string): Promise<ReportDoc | null> =>
    (await refs.reports(userId).doc(reportId).get()).data() ?? null,

  list: async (userId: string, limit: number): Promise<ReportWithId[]> => {
    const snap = await refs.reports(userId).orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  },

  countSince: async (userId: string, sinceMs: number) =>
    (await refs.reports(userId).where('createdAt', '>', sinceMs).count().get()).data().count,

  patch: (userId: string, reportId: string, patch: Partial<ReportDoc>) =>
    refs.reports(userId).doc(reportId).set({ ...patch, updatedAt: Date.now() }, { merge: true }),

  /** (Re)queue for generation: locked / failed / stale → processing. */
  queue: (userId: string, reportId: string) =>
    db.runTransaction(async (tx) => {
      const ref = refs.reports(userId).doc(reportId);
      const report = (await tx.get(ref)).data();
      if (!report) return null;
      if (report.status === 'complete' || (report.status === 'processing' && !isStale(report))) return report;
      const next: ReportDoc = { ...report, status: 'processing', stage: 'received', error: null, lockedUntil: null, updatedAt: Date.now() };
      tx.set(ref, next);
      return next;
    }),

  /**
   * Claims a report for generation. Returns null if another runner holds the lock or it is not
   * waiting — so the Vercel inline runner and the Firebase trigger never process it twice.
   *
   * Paid-access gate: generation only ever starts when the report is readable (services/reportAccess:
   * an active subscription, plus a one-time purchase for report types not included in it). Checked here,
   * inside the claim transaction, because every path that generates (inline runner, Firestore trigger,
   * retries) goes through claim(). A report queued without access is put back to "locked" (a purchase,
   * if any, is kept) and nothing is generated.
   */
  claim: (userId: string, reportId: string) =>
    db.runTransaction(async (tx) => {
      const ref = refs.reports(userId).doc(reportId);
      const [reportSnap, userSnap] = await Promise.all([tx.get(ref), tx.get(refs.user(userId))]);
      const report = reportSnap.data();
      const user = userSnap.data();
      const now = Date.now();
      if (!report || report.status !== 'processing') return null;
      if (report.lockedUntil && report.lockedUntil > now) return null;
      if (!canGenerate(user, report)) {
        tx.set(ref, { ...report, status: 'locked', stage: 'received', error: null, lockedUntil: null, updatedAt: now });
        return { blocked: true as const };
      }
      const next: ReportDoc = { ...report, stage: 'numbers', attempts: report.attempts + 1, lockedUntil: now + LOCK_MS, updatedAt: now };
      tx.set(ref, next);
      return next;
    }),
};
