/**
 * One report per type: a user has at most one report of each type. Asking for a type they already have
 * returns that report instead of creating (and generating) another one — whatever details are entered,
 * on a double tap, from a second device, or when opening the report form again (reportsRepo.createWithPick).
 * The report list also hides identical copies made before this rule (oneReportPerKey).
 * Pure functions (no Firestore) so the rules are unit-tested.
 */
import type { ReportDoc, ReportInput, ReportStatus, ReportType } from '../types';

/** A report "processing" for longer than this is treated as failed (the runner died). */
export const STALE_PROCESSING_MS = 6 * 60_000;

const normalise = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * What a report is about: its type, every detail the user entered, and the name it is written for (reports
 * without a name field use the profile name — see reportGenerator). Case and extra spaces are ignored;
 * empty optional fields count as not given.
 */
export const reportKey = (type: ReportType, input: ReportInput, profileName: string) => {
  const fields: Record<string, string> = {};
  for (const [field, value] of Object.entries(input)) {
    if (typeof value === 'string' && value.trim()) fields[field] = normalise(value);
  }
  fields.fullName ??= normalise(profileName);
  const sorted = Object.keys(fields).sort().map((field) => `${field}=${fields[field]}`);
  return `${type}|${sorted.join('|')}`;
};

export const reportKeyOf = (report: Pick<ReportDoc, 'type' | 'input' | 'profileSnapshot'>) =>
  reportKey(report.type, report.input, report.profileSnapshot.fullName);

type Candidate = { id: string; report: Pick<ReportDoc, 'status' | 'updatedAt' | 'createdAt' | 'purchase'> & { saved?: boolean } };

const effectiveStatus = (r: Pick<ReportDoc, 'status' | 'updatedAt'>, now: number): ReportStatus =>
  r.status === 'processing' && now - r.updatedAt > STALE_PROCESSING_MS ? 'failed' : r.status;

const RANK: Record<ReportStatus, number> = { complete: 3, processing: 2, locked: 1, failed: 0 };

/**
 * The existing report to reuse among those with the same key: a finished one first, then one being
 * generated, then a locked one, then a failed one; a bought one before one that is not; then one the user
 * saved; then the newest.
 */
export const pickExisting = <T extends Candidate>(candidates: T[], now = Date.now()): T | null => {
  let best: T | null = null;
  const score = (c: T) => [
    RANK[effectiveStatus(c.report, now)],
    c.report.purchase && !c.report.purchase.revokedAt ? 1 : 0,
    c.report.saved ? 1 : 0,
    c.report.createdAt,
  ];
  for (const c of candidates) {
    if (!best) {
      best = c;
      continue;
    }
    const [a, b] = [score(c), score(best)];
    const i = a.findIndex((v, k) => v !== b[k]);
    if (i !== -1 && a[i] > b[i]) best = c;
  }
  return best;
};

/**
 * The report list with one report per set of identical details (copies made before reports were reused):
 * the one pickExisting chooses is shown, the others are only hidden — they stay in the database and still
 * open by id. Keeps the order of `reports` (newest first from the repository).
 */
export const oneReportPerKey = <T extends { id: string } & Pick<ReportDoc, 'type' | 'input' | 'profileSnapshot' | 'status' | 'updatedAt' | 'createdAt' | 'purchase' | 'saved'>>(
  reports: T[],
  now = Date.now(),
): T[] => {
  const groups = new Map<string, T[]>();
  for (const r of reports) {
    const key = reportKeyOf(r);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const shown = new Set<string>();
  for (const group of groups.values()) {
    const best = pickExisting(group.map((r) => ({ id: r.id, report: r })), now);
    if (best) shown.add(best.id);
  }
  return reports.filter((r) => shown.has(r.id));
};

/**
 * The report was never generated (locked, failed, or stuck in processing, with no content): reusing it may
 * take the details just entered. A generated report — or one being generated — keeps its details.
 */
export const neverGenerated = (report: Pick<ReportDoc, 'status' | 'updatedAt' | 'content'>, now = Date.now()) => {
  const status = effectiveStatus(report, now);
  return !report.content && (status === 'locked' || status === 'failed');
};

/**
 * What happens to the reused report. A finished report or one being generated is returned untouched
 * (never generated again). A locked or failed one starts generating if the user can read it now; a failed
 * one the user cannot read goes back to locked (it opens after subscribing / buying).
 */
export const reuseTransition = (
  report: Pick<ReportDoc, 'status' | 'updatedAt'>,
  canGenerateNow: boolean,
  now = Date.now(),
): 'keep' | 'start' | 'lock' => {
  const status = effectiveStatus(report, now);
  if (status === 'complete' || status === 'processing') return 'keep';
  if (canGenerateNow) return 'start';
  return status === 'failed' ? 'lock' : 'keep';
};
