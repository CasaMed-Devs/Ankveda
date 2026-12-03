import { router } from 'expo-router';
import { useState } from 'react';

import { appAlert } from '@/components/AppAlert';
import { toast } from '@/components/Toast';
import { useSubscribe } from '@/hooks/useSubscribe';
import { api, ApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { cacheReport } from '@/lib/queries';
import { shortReportTitle } from '@/lib/report-types';
import type { Plan } from '@/lib/types';

/**
 * The report of the user's included type that is still waiting to be written — e.g. the one picked after
 * About you, when the trial is bought later from Home / Profile instead of right after picking. The server
 * also starts it on activation (services/pendingReports); this only takes the user to it.
 */
const waitingIncludedReportId = async (): Promise<string | undefined> => {
  const type = useAuthStore.getState().user?.includedReportType;
  if (!type) return undefined;
  try {
    const { reports } = await api.reports();
    return reports.find((r) => r.type === type && r.access === 'open' && (r.status === 'locked' || r.status === 'processing'))?.id;
  } catch {
    return undefined;
  }
};

/**
 * Subscribe to the featured plan, then — if a report is waiting — start generating it and move to the
 * processing screen. A report type that is not included in the plan goes to its one-time unlock screen.
 * Without a reportId (paywall opened from Home / Profile / Chat) the waiting report of the user's included
 * type is used, so the report picked during onboarding is always delivered.
 */
export const usePremiumCheckout = (reportId?: string) => {
  const { subscribe, busy } = useSubscribe();
  const [generating, setGenerating] = useState(false);

  const checkout = async (plan: Plan) => {
    const ok = await subscribe(plan, reportId);
    if (!ok) return;

    setGenerating(true);
    try {
      const target = reportId ?? (await waitingIncludedReportId());
      if (!target) {
        if (router.canGoBack()) router.back();
        else router.replace('/home');
        return;
      }
      if (!reportId) {
        const type = useAuthStore.getState().user?.includedReportType;
        toast.info(`Your ${shortReportTitle(type).toLowerCase()} report is being prepared.`);
      }
      const { report } = await api.generateReport(target);
      cacheReport(report);
      router.replace(`/report/${target}/processing`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'purchase_required' && reportId) {
        router.replace(`/report/${reportId}/unlock`);
        return;
      }
      appAlert({ title: 'Your report', message: e instanceof ApiError ? e.message : 'We could not start your report. Please try again.' });
    } finally {
      setGenerating(false);
    }
  };

  return { checkout, busy: busy || generating };
};
