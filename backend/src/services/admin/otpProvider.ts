/**
 * Dashboard side of the multi-provider OTP delivery (see services/otpProviders.ts): read / change the
 * provider settings (each change is written to the audit log in the SAME transaction), delivery stats,
 * recent per-request delivery logs and the change history.
 */
import { db, refs } from '../../db/firestore';
import { HttpError } from '../../lib/http';
import type { AdminActor } from '../../types';
import {
  DEFAULT_OTP_CONFIG,
  isOtpProvider,
  last10,
  loadOtpProviderConfig,
  MAX_TEST_NUMBERS,
  otpProviderConfigRef,
  parseOtpConfig,
  todayIstKey,
  type OtpProviderConfig,
} from '../otpProviders';
import { audit } from './audit';

export const describeOtpChanges = (before: OtpProviderConfig, after: OtpProviderConfig): string[] => {
  const out: string[] = [];
  if (before.everyoneProvider !== after.everyoneProvider) out.push(`Everyone: ${before.everyoneProvider} → ${after.everyoneProvider}`);
  if (before.testProvider !== after.testProvider) out.push(`Test numbers: ${before.testProvider} → ${after.testProvider}`);
  for (const p of after.testUserPhoneNumbers.filter((n) => !before.testUserPhoneNumbers.includes(n))) out.push(`Added test number ${p}`);
  for (const p of before.testUserPhoneNumbers.filter((n) => !after.testUserPhoneNumbers.includes(n))) out.push(`Removed test number ${p}`);
  return out;
};

export const getOtpProviderConfig = () => loadOtpProviderConfig();

/** One transaction: the setting and its audit entry exist together or not at all. */
const commit = (actor: AdminActor, patch: (before: OtpProviderConfig) => Partial<OtpProviderConfig>): Promise<OtpProviderConfig> =>
  db.runTransaction(async (tx) => {
    const ref = otpProviderConfigRef();
    const snap = await tx.get(ref);
    const before = snap.exists ? parseOtpConfig(snap.data()) : DEFAULT_OTP_CONFIG;
    const after: OtpProviderConfig = { ...before, ...patch(before) };
    if (after.testUserPhoneNumbers.length > MAX_TEST_NUMBERS) throw new HttpError(400, `At most ${MAX_TEST_NUMBERS} test numbers.`, 'validation');
    tx.set(ref, { ...after, updatedAt: Date.now(), updatedBy: actor.email ?? actor.uid }, { merge: true });
    audit.inTx(tx, { action: 'otp_provider.update', actor, details: { changes: describeOtpChanges(before, after), before, after } });
    return after;
  });

export const setOtpProviders = (actor: AdminActor, input: { everyoneProvider?: unknown; testProvider?: unknown }) => {
  const patch: Partial<OtpProviderConfig> = {};
  if (input.everyoneProvider !== undefined) {
    if (!isOtpProvider(input.everyoneProvider)) throw new HttpError(400, 'everyoneProvider must be "voicensms", "cil" or "default".', 'validation');
    patch.everyoneProvider = input.everyoneProvider;
  }
  if (input.testProvider !== undefined) {
    if (!isOtpProvider(input.testProvider)) throw new HttpError(400, 'testProvider must be "voicensms", "cil" or "default".', 'validation');
    patch.testProvider = input.testProvider;
  }
  if (Object.keys(patch).length === 0) throw new HttpError(400, 'Provide everyoneProvider and/or testProvider.', 'validation');
  return commit(actor, () => patch);
};

export const addOtpTestNumber = (actor: AdminActor, raw: unknown) => {
  const phone = last10(raw);
  if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Enter a valid 10-digit mobile number.', 'validation');
  return commit(actor, (b) => ({
    testUserPhoneNumbers: b.testUserPhoneNumbers.includes(phone) ? b.testUserPhoneNumbers : [...b.testUserPhoneNumbers, phone],
  }));
};

export const removeOtpTestNumber = (actor: AdminActor, raw: unknown) => {
  const phone = last10(raw);
  if (phone.length !== 10) throw new HttpError(400, 'A 10-digit number is required.', 'validation');
  return commit(actor, (b) => ({ testUserPhoneNumbers: b.testUserPhoneNumbers.filter((p) => p !== phone) }));
};

/** Daily counters for the last `days` IST days (default 7, max 90) plus totals. */
export const getOtpStats = async (daysRaw: unknown) => {
  const days = Math.min(Math.max(Math.floor(Number(daysRaw)) || 7, 1), 90);
  const dates = Array.from({ length: days }, (_, i) => todayIstKey(Date.now() - i * 86_400_000));
  const snaps = await Promise.all(dates.map((d) => db.collection('otpStats').doc(d).get()));
  const totals: Record<string, number> = {};
  const perDay = snaps.map((s, i) => {
    const counters: Record<string, number> = {};
    for (const [k, v] of Object.entries(s.data() ?? {})) {
      if (typeof v === 'number' && k !== 'updatedAt') {
        counters[k] = v;
        totals[k] = (totals[k] ?? 0) + v;
      }
    }
    return { date: dates[i]!, counters };
  });
  return { days: perDay, totals };
};

export const listOtpDeliveryLogs = async (limitRaw: unknown) => {
  const limit = Math.min(Math.max(Number(limitRaw) || 25, 1), 100);
  const snap = await db.collection('otpDeliveryLogs').orderBy('createdAt', 'desc').limit(limit).get();
  return {
    logs: snap.docs.map((d) => {
      const a = d.data();
      return {
        id: d.id,
        phone: a.phone ?? '',
        audience: a.audience ?? 'everyone',
        selected: a.selected ?? null,
        final: a.final ?? null,
        fallbacks: a.fallbacks ?? 0,
        resend: a.resend === true,
        env: a.env ?? null,
        attempts: Array.isArray(a.attempts) ? a.attempts : [],
        createdAt: typeof a.createdAt === 'number' ? a.createdAt : null,
      };
    }),
  };
};

/** Settings change history, newest first (equality query, sorted here — changes are rare). */
export const listOtpProviderChanges = async () => {
  const snap = await refs.adminAuditLog().where('action', '==', 'otp_provider.update').get();
  const changes = snap.docs
    .map((d) => {
      const l = d.data();
      const list = (l.details as { changes?: unknown } | undefined)?.changes;
      return { id: d.id, at: l.createdAt, adminEmail: l.actor?.email ?? '', changes: Array.isArray(list) ? (list as string[]) : [] };
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, 25);
  return { changes };
};
