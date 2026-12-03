import { usersRepo } from '../db/repositories/users';
import { reportsRepo } from '../db/repositories/reports';
import { startReport } from '../jobs/reportRunner';
import { logger } from '../lib/logger';
import { isPremiumUser } from './entitlement';
import { includedTypeOf } from './includedReport';

/** At most this many waiting reports are generated at once on activation (bounds OpenAI cost). */
const MAX_ON_ACTIVATION = 3;

/**
 * The subscription just became (or still is) active: generate the reports of the user's included type that
 * are still locked — typically the report picked after "About you", created before the trial was bought.
 * Runs for every activation path (app verify / status poll, webhook, restore, admin grant), so a trial bought
 * later from Home, or with the app closed right after paying, still produces the report.
 *
 * Idempotent: queue() only moves locked/failed reports to processing, and claim() re-checks access in a
 * transaction before generating. Best-effort: errors are logged, never thrown to the payment flow.
 */
export const startIncludedReports = async (userId: string, firstReportId?: string | null) => {
  try {
    const user = await usersRepo.get(userId);
    if (!user || !isPremiumUser(user)) return;
    const type = includedTypeOf(user);
    if (!type) return;
    const locked = await reportsRepo.listLockedOfType(userId, type, 50);
    // The report the trial was bought from goes first (when it is of the included type and still waiting).
    const first = locked.find((r) => r.id === firstReportId);
    const waiting = (first ? [first, ...locked.filter((r) => r !== first)] : locked).slice(0, MAX_ON_ACTIVATION);
    for (const report of waiting) {
      const queued = await reportsRepo.queue(userId, report.id);
      if (queued?.status === 'processing' && queued.stage === 'received') startReport(userId, report.id);
    }
    if (waiting.length) logger.info('Included reports queued on activation', { userId, type, count: waiting.length });
  } catch (error) {
    logger.warn('Could not start included reports on activation', { userId, error });
  }
};
