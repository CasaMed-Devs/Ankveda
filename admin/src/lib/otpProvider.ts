// OTP delivery settings — multi-provider SMS (VoiceNSMS / CIL / default key). Backend: routes/admin.ts → /admin/otp-provider.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, apiEnv } from './api';

export type OtpProvider = 'voicensms' | 'cil' | 'default';
export type OtpAudience = 'everyone' | 'test';
export type OtpCounters = Record<string, number>;

export type OtpProviderConfig = { everyoneProvider: OtpProvider; testProvider: OtpProvider; testUserPhoneNumbers: string[] };
export type OtpAttempt = { provider: OtpProvider; ok: boolean; ms: number; error?: string };
export type OtpDeliveryLog = {
  id: string;
  phone: string;
  audience: OtpAudience;
  selected: OtpProvider | null;
  final: OtpProvider | null;
  fallbacks: number;
  resend: boolean;
  env: string | null;
  attempts: OtpAttempt[];
  createdAt: number | null;
};
export type OtpChange = { id: string; at: number; adminEmail: string; changes: string[] };

export const OTP_PROVIDERS: OtpProvider[] = ['voicensms', 'cil', 'default'];
export const OTP_LABEL: Record<OtpProvider, { name: string; hint: string }> = {
  voicensms: { name: 'VoiceNSMS', hint: 'SMS via VoiceNSMS. Falls back to CIL, then Default key.' },
  cil: { name: 'CIL', hint: 'SMS via CIL. Falls back to VoiceNSMS, then Default key.' },
  default: { name: 'Default key', hint: 'No SMS sent — the app fills the code in and logs the user in. Needs the latest app build to auto-fill.' },
};

export const otpStat = (c: OtpCounters, audience: OtpAudience, metric: string, ...parts: string[]) => c[[audience, metric, ...parts].join('__')] ?? 0;

const key = (...parts: unknown[]) => [apiEnv(), 'otp-provider', ...parts];

export const useOtpConfig = () => useQuery({ queryKey: key('config'), queryFn: () => api<OtpProviderConfig>('GET', '/admin/otp-provider') });
export const useOtpStats = (days: number) =>
  useQuery({ queryKey: key('stats', days), queryFn: () => api<{ totals: OtpCounters }>('GET', '/admin/otp-provider/stats', { query: { days } }) });
export const useOtpLogs = () =>
  useQuery({ queryKey: key('logs'), queryFn: () => api<{ logs: OtpDeliveryLog[] }>('GET', '/admin/otp-provider/logs', { query: { limit: 25 } }) });
export const useOtpChanges = () => useQuery({ queryKey: key('history'), queryFn: () => api<{ changes: OtpChange[] }>('GET', '/admin/otp-provider/history') });

/** Any change: refresh the settings, the history and the stats shown next to them. */
const useOtpMutation = <V,>(fn: (v: V) => Promise<OtpProviderConfig>) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (cfg) => {
      qc.setQueryData(key('config'), cfg);
      void qc.invalidateQueries({ queryKey: key('history') });
    },
  });
};

export const useSetOtpProviders = () =>
  useOtpMutation((body: { everyoneProvider?: OtpProvider; testProvider?: OtpProvider }) => api<OtpProviderConfig>('PUT', '/admin/otp-provider', { body }));
export const useAddOtpTestNumber = () =>
  useOtpMutation((phone: string) => api<OtpProviderConfig>('POST', '/admin/otp-provider/test-numbers', { body: { phone } }));
export const useRemoveOtpTestNumber = () =>
  useOtpMutation((phone: string) => api<OtpProviderConfig>('DELETE', `/admin/otp-provider/test-numbers/${phone}`));
