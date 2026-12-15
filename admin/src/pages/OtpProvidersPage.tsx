import { useState } from 'react';

import { PageIntro } from '@/components/layout/Page';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { ErrorState, Skeleton } from '@/components/ui/Feedback';
import { Input, Select } from '@/components/ui/Form';
import { useToast } from '@/components/ui/Overlay';
import { errorMessage } from '@/lib/api';
import { dateTime } from '@/lib/format';
import {
  OTP_LABEL,
  OTP_PROVIDERS,
  otpStat,
  useAddOtpTestNumber,
  useOtpChanges,
  useOtpConfig,
  useOtpLogs,
  useOtpStats,
  useRemoveOtpTestNumber,
  useSetOtpProviders,
  type OtpAudience,
  type OtpCounters,
  type OtpProvider,
} from '@/lib/otpProvider';

const Picker = ({ name, value, disabled, onPick }: { name: string; value: OtpProvider; disabled: boolean; onPick: (p: OtpProvider) => void }) => (
  <div role="radiogroup" aria-label={name} className="flex flex-col gap-3 px-5 pb-5">
    {OTP_PROVIDERS.map((p) => (
      <label key={p} className="flex cursor-pointer items-start gap-3 text-sm text-ink">
        <input type="radio" name={name} className="mt-1" checked={value === p} disabled={disabled} onChange={() => onPick(p)} />
        <span>
          <span className="font-medium">{OTP_LABEL[p].name}</span>
          <span className="block text-[13px] text-ink-3">{OTP_LABEL[p].hint}</span>
        </span>
      </label>
    ))}
  </div>
);

const th = 'px-3 py-2 text-left text-[12px] font-semibold uppercase tracking-wide text-ink-3';
const td = 'px-3 py-2 text-sm text-ink';

const StatsTable = ({ audience, totals }: { audience: OtpAudience; totals: OtpCounters }) => (
  <Card>
    <CardHeader
      title={audience === 'everyone' ? 'Everyone' : 'Test numbers'}
      description={`${otpStat(totals, audience, 'requests')} requests · ${otpStat(totals, audience, 'resend')} resends`}
    />
    <div className="overflow-x-auto px-2 pb-3">
      <table className="w-full">
        <thead>
          <tr>
            {['Provider', 'Selected', 'Attempts', 'OK', 'Failed', 'Handled'].map((h) => (
              <th key={h} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {OTP_PROVIDERS.map((p) => (
            <tr key={p} className="border-t border-line">
              <td className={td}>{OTP_LABEL[p].name}</td>
              <td className={td}>{otpStat(totals, audience, 'selected', p)}</td>
              <td className={td}>{otpStat(totals, audience, 'attempt', p)}</td>
              <td className={td}>{otpStat(totals, audience, 'ok', p)}</td>
              <td className={td}>{otpStat(totals, audience, 'fail', p)}</td>
              <td className={td}>{otpStat(totals, audience, 'final', p)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <p className="px-5 pb-4 text-[12px] text-ink-3">
      Fallbacks: VoiceNSMS→CIL {otpStat(totals, audience, 'fallback', 'voicensms', 'to', 'cil')} · VoiceNSMS→Default{' '}
      {otpStat(totals, audience, 'fallback', 'voicensms', 'to', 'default')} · CIL→VoiceNSMS {otpStat(totals, audience, 'fallback', 'cil', 'to', 'voicensms')} ·
      CIL→Default {otpStat(totals, audience, 'fallback', 'cil', 'to', 'default')}
    </p>
  </Card>
);

export const OtpProvidersPage = () => {
  const toast = useToast();
  const config = useOtpConfig();
  const [days, setDays] = useState(7);
  const stats = useOtpStats(days);
  const logs = useOtpLogs();
  const changes = useOtpChanges();
  const setProviders = useSetOtpProviders();
  const addNumber = useAddOtpTestNumber();
  const removeNumber = useRemoveOtpTestNumber();
  const [phone, setPhone] = useState('');
  const busy = setProviders.isPending || addNumber.isPending || removeNumber.isPending;

  const run = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      toast.success(done);
    } catch (e) {
      toast.error('Could not save', errorMessage(e));
    }
  };

  if (config.isError) return <ErrorState error={config.error} onRetry={() => void config.refetch()} />;
  const cfg = config.data;
  const totals = stats.data?.totals ?? {};

  return (
    <div className="flex flex-col gap-5">
      <PageIntro description="Choose how login OTPs are delivered. The selected provider is tried first, then the other SMS provider, then Default key (no SMS). On a resend the two SMS providers swap." />

      {!cfg ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          <Card>
            <CardHeader title="Everyone" description="Used for every number that is not a test number." />
            <Picker
              name="everyone"
              value={cfg.everyoneProvider}
              disabled={busy}
              onPick={(p) => void run(() => setProviders.mutateAsync({ everyoneProvider: p }), `Everyone now uses ${OTP_LABEL[p].name}.`)}
            />
          </Card>
          <Card>
            <CardHeader title="Test numbers" description="Numbers below use this provider instead." />
            <Picker
              name="test"
              value={cfg.testProvider}
              disabled={busy}
              onPick={(p) => void run(() => setProviders.mutateAsync({ testProvider: p }), `Test numbers now use ${OTP_LABEL[p].name}.`)}
            />
            <div className="flex gap-2 px-5 pb-3">
              <Input
                value={phone}
                inputMode="numeric"
                placeholder="10-digit mobile number"
                onChange={(e) => setPhone(e.target.value.replace(/[^\d\s+]/g, ''))}
              />
              <Button
                variant="primary"
                loading={addNumber.isPending}
                disabled={busy || phone.replace(/\D/g, '').length < 10}
                onClick={() => void run(async () => { await addNumber.mutateAsync(phone); setPhone(''); }, 'Test number added.')}
              >
                Add
              </Button>
            </div>
            <ul className="flex flex-col gap-1 px-5 pb-5">
              {cfg.testUserPhoneNumbers.length === 0 && <li className="text-[13px] text-ink-3">No test numbers.</li>}
              {cfg.testUserPhoneNumbers.map((p) => (
                <li key={p} className="flex items-center justify-between text-sm text-ink">
                  {p}
                  <Button size="sm" disabled={busy} onClick={() => void run(() => removeNumber.mutateAsync(p), 'Test number removed.')}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      <div className="flex items-center gap-3">
        <h2 className="text-[15px] font-semibold text-ink">Delivery stats</h2>
        <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-auto">
          {[1, 7, 30, 90].map((d) => (
            <option key={d} value={d}>
              Last {d} day{d > 1 ? 's' : ''}
            </option>
          ))}
        </Select>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <StatsTable audience="everyone" totals={totals} />
        <StatsTable audience="test" totals={totals} />
      </div>

      <Card>
        <CardHeader title="Recent OTP requests" />
        <div className="overflow-x-auto px-2 pb-3">
          <table className="w-full">
            <thead>
              <tr>
                {['Time', 'Phone', 'Audience', 'Type', 'Attempts', 'Handled by'].map((h) => (
                  <th key={h} className={th}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(logs.data?.logs ?? []).length === 0 && (
                <tr>
                  <td className={td} colSpan={6}>
                    No requests yet.
                  </td>
                </tr>
              )}
              {(logs.data?.logs ?? []).map((l) => (
                <tr key={l.id} className="border-t border-line">
                  <td className={td}>{dateTime(l.createdAt)}</td>
                  <td className={td}>{l.phone}</td>
                  <td className={td}>{l.audience}</td>
                  <td className={td}>{l.resend ? 'Resend' : 'First send'}</td>
                  <td className={td}>
                    {l.attempts.map((a, i) => (
                      <span key={i} title={a.error} className={a.ok ? '' : 'text-danger'}>
                        {i > 0 ? ' → ' : ''}
                        {OTP_LABEL[a.provider].name} ({a.ok ? 'ok' : 'failed'}, {a.ms}ms)
                      </span>
                    ))}
                  </td>
                  <td className={td}>{l.final ? <Badge tone={l.final === 'default' ? 'warning' : 'success'}>{OTP_LABEL[l.final].name}</Badge> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader title="Change history" />
        <ul className="flex flex-col gap-3 px-5 pb-5">
          {(changes.data?.changes ?? []).length === 0 && <li className="text-[13px] text-ink-3">No changes yet.</li>}
          {(changes.data?.changes ?? []).map((c) => (
            <li key={c.id} className="text-sm text-ink">
              <span className="block text-[12px] text-ink-3">
                {dateTime(c.at)} · {c.adminEmail}
              </span>
              {c.changes.join('; ') || 'No effective change'}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
};
