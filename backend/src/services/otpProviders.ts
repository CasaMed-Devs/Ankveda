import { config } from '../config';
import { db } from '../db/firestore';
import { logger } from '../lib/logger';
import { sendOtpSms } from './sms';

/**
 * Multi-provider SMS OTP delivery (ported from Looksy / Vireel / FutureYogi / Maya / Hastrekha).
 *
 * Providers: 'voicensms' (SMS), 'cil' (SMS), 'default' (no SMS — the code goes back to the app).
 *
 * Chain: selected provider -> the other SMS provider -> 'default'. On a RESEND the two SMS providers
 * are swapped, so a user whose SMS never arrived gets the next one from a different provider.
 * A provider "fails" on a network error, the 8 s timeout, an HTTP/provider rejection, or (CIL) TransID 0.
 * The SAME code is sent by whichever provider succeeds, so a late SMS from an earlier provider still works.
 *
 * Config: Firestore appConfig/otpProvider, read fresh on every request (no client can read it — rules deny
 * all). Missing / invalid / unreadable config = VoiceNSMS for everyone, exactly the previous behaviour.
 *
 * Stats: otpStats/{IST date} (flat counters) + otpDeliveryLogs/{auto} (30-day expireAt).
 */

export type OtpProvider = 'voicensms' | 'cil' | 'default';
export type OtpAudience = 'everyone' | 'test';

export type OtpProviderConfig = {
  everyoneProvider: OtpProvider;
  testProvider: OtpProvider;
  /** 10-digit numbers that use `testProvider`. */
  testUserPhoneNumbers: string[];
};

export type OtpAttempt = { provider: OtpProvider; ok: boolean; ms: number; error?: string };

export const OTP_PROVIDERS: readonly OtpProvider[] = ['voicensms', 'cil', 'default'];
export const MAX_TEST_NUMBERS = 200;
const SMS_TIMEOUT_MS = 8_000;

export const DEFAULT_OTP_CONFIG: OtpProviderConfig = {
  everyoneProvider: 'voicensms',
  testProvider: 'voicensms',
  testUserPhoneNumbers: [],
};

export const otpProviderConfigRef = () => db.collection('appConfig').doc('otpProvider');

export const isOtpProvider = (v: unknown): v is OtpProvider => OTP_PROVIDERS.includes(v as OtpProvider);
export const last10 = (p: unknown): string => String(p ?? '').replace(/\D/g, '').slice(-10);

/** Fetch errors can embed the request URL, which carries the SMS credentials as query params. */
export const redactUrlSecrets = (text: unknown): string => String(text).replace(/([?&](?:uid|pwd|ukey)=)[^&\s]*/gi, '$1***');

// ── Config ───────────────────────────────────────────────────────────────────

export const parseOtpConfig = (data: Record<string, unknown> | undefined): OtpProviderConfig => {
  const d = data ?? {};
  const numbers = Array.isArray(d.testUserPhoneNumbers)
    ? [...new Set(d.testUserPhoneNumbers.map(last10).filter((p) => p.length === 10))]
    : [];
  return {
    everyoneProvider: isOtpProvider(d.everyoneProvider) ? d.everyoneProvider : DEFAULT_OTP_CONFIG.everyoneProvider,
    testProvider: isOtpProvider(d.testProvider) ? d.testProvider : DEFAULT_OTP_CONFIG.testProvider,
    testUserPhoneNumbers: numbers,
  };
};

export const loadOtpProviderConfig = async (): Promise<OtpProviderConfig> => {
  try {
    const snap = await otpProviderConfigRef().get();
    return snap.exists ? parseOtpConfig(snap.data()) : DEFAULT_OTP_CONFIG;
  } catch (error) {
    logger.error('OTP provider config unreadable, defaulting to voicensms', { error: String(error) });
    return DEFAULT_OTP_CONFIG;
  }
};

export const resolveOtpProvider = (cfg: OtpProviderConfig, phone10: string): { audience: OtpAudience; provider: OtpProvider } =>
  cfg.testUserPhoneNumbers.some((p) => last10(p) === phone10)
    ? { audience: 'test', provider: cfg.testProvider }
    : { audience: 'everyone', provider: cfg.everyoneProvider };

export const buildProviderChain = (selected: OtpProvider, resend = false): OtpProvider[] => {
  if (selected === 'default') return ['default'];
  const other: OtpProvider = selected === 'voicensms' ? 'cil' : 'voicensms';
  return resend ? [other, selected, 'default'] : [selected, other, 'default'];
};

// ── CIL sender: resolves when CIL ACCEPTED the SMS, throws otherwise ─────────
// "Accepted" is not "delivered": a DLT template mismatch is dropped by the carrier after the API said success.

export const sendViaCil = async (phone: string, otp: string): Promise<void> => {
  const cil = config.cil;
  if (!cil) throw new Error('CIL credentials (CIL_UID / CIL_PWD) are not configured');
  const params = new URLSearchParams({
    uid: cil.uid,
    pwd: cil.pwd,
    mobiles: phone,
    message: cil.messageTemplate.replace('{app}', cil.appName).replace('{otp}', otp),
    senderid: cil.senderId,
    tid: cil.templateId,
    return: '2', // JSON: {"SendSMS":{"TransID":"...","error":"..."}}
  });
  const response = await fetch(`http://cilsms.com/MoreSms.aspx?${params.toString()}`, { signal: AbortSignal.timeout(SMS_TIMEOUT_MS) });
  const body = await response.text();
  if (!response.ok) throw new Error(`CIL HTTP ${response.status}`);

  let transId = '0';
  let apiError = '';
  try {
    const parsed = (JSON.parse(body) as { SendSMS?: { TransID?: unknown; error?: unknown } })?.SendSMS ?? {};
    transId = String(parsed.TransID ?? '0');
    apiError = String(parsed.error ?? '');
  } catch {
    throw new Error('CIL returned an unreadable response');
  }
  if (!/^\d+$/.test(transId) || Number(transId) === 0) throw new Error(`CIL rejected the SMS${apiError ? `: ${apiError}` : ''}`);
};

// ── Stats + delivery log (never throws: stats must not break login) ──────────

export const statKey = (audience: OtpAudience, metric: string, ...parts: string[]) => [audience, metric, ...parts].join('__');
export const todayIstKey = (now = Date.now()) => new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10);
const maskPhone10 = (p: string) => (p.length === 10 ? `${p.slice(0, 2)}******${p.slice(-2)}` : '**********');

export const buildCounters = (audience: OtpAudience, selected: OtpProvider, attempts: OtpAttempt[], resend: boolean) => {
  const counters: Record<string, number> = {};
  const add = (key: string) => {
    counters[key] = (counters[key] ?? 0) + 1;
  };
  add(statKey(audience, 'requests'));
  add(statKey(audience, 'selected', selected));
  if (resend) add(statKey(audience, 'resend'));
  let fallbacks = 0;
  attempts.forEach((a, i) => {
    add(statKey(audience, 'attempt', a.provider));
    add(statKey(audience, a.ok ? 'ok' : 'fail', a.provider));
    const next = attempts[i + 1];
    if (!a.ok && next) {
      add(statKey(audience, 'fallback', a.provider, 'to', next.provider));
      fallbacks++;
    }
  });
  const final = [...attempts].reverse().find((a) => a.ok)?.provider ?? null;
  if (final) add(statKey(audience, 'final', final));
  return { counters, final, fallbacks };
};

const recordDelivery = async (d: { phone: string; audience: OtpAudience; selected: OtpProvider; attempts: OtpAttempt[]; resend: boolean }) => {
  try {
    const { FieldValue } = await import('firebase-admin/firestore');
    const { counters, final, fallbacks } = buildCounters(d.audience, d.selected, d.attempts, d.resend);
    const increments = Object.fromEntries(Object.entries(counters).map(([k, v]) => [k, FieldValue.increment(v)]));
    const date = todayIstKey();
    await db.collection('otpStats').doc(date).set({ date, ...increments, updatedAt: Date.now() }, { merge: true });
    await db.collection('otpDeliveryLogs').doc().set({
      phone: maskPhone10(d.phone),
      audience: d.audience,
      selected: d.selected,
      attempts: d.attempts,
      final,
      fallbacks,
      resend: d.resend,
      env: config.appEnv,
      createdAt: Date.now(),
      expireAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
    });
  } catch (error) {
    logger.error('Failed to record OTP delivery stats', { error: redactUrlSecrets(error) });
  }
};

// ── Chain runner ─────────────────────────────────────────────────────────────

export type SmsSenders = Record<'voicensms' | 'cil', (phone: string, otp: string) => Promise<void>>;

const defaultSenders: SmsSenders = { voicensms: sendOtpSms, cil: sendViaCil };

/**
 * Walks the chain. Returns the provider that handled the request; 'default' means NO SMS went out and the
 * caller must hand the code to the app.
 */
export const deliverOtp = async (
  phone: string,
  otp: string,
  resend = false,
  senders: SmsSenders = defaultSenders,
  cfg?: OtpProviderConfig,
): Promise<OtpProvider> => {
  const { audience, provider: selected } = resolveOtpProvider(cfg ?? (await loadOtpProviderConfig()), phone);
  const attempts: OtpAttempt[] = [];
  let finalProvider: OtpProvider = 'default';

  for (const provider of buildProviderChain(selected, resend)) {
    if (provider === 'default') {
      attempts.push({ provider, ok: true, ms: 0 });
      finalProvider = provider;
      break;
    }
    const startedAt = Date.now();
    try {
      await senders[provider](phone, otp);
      attempts.push({ provider, ok: true, ms: Date.now() - startedAt });
      finalProvider = provider;
      break;
    } catch (error) {
      const message = redactUrlSecrets(error instanceof Error ? error.message : error);
      logger.error('OTP provider failed, trying next', { provider, error: message });
      attempts.push({ provider, ok: false, ms: Date.now() - startedAt, error: message.slice(0, 200) });
    }
  }

  await recordDelivery({ phone, audience, selected, attempts, resend });
  logger.info('OTP delivery chain done', { audience, selected, resend, deliveredVia: finalProvider });
  return finalProvider;
};
