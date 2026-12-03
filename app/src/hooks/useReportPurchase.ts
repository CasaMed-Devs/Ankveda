import { router } from 'expo-router';
import { useState } from 'react';

import { appAlert } from '@/components/AppAlert';
import { toast } from '@/components/Toast';
import { analytics } from '@/lib/analytics';
import { api, ApiError } from '@/lib/api';
import { cacheReport } from '@/lib/queries';
import { CANCEL_CHECK_DELAYS_MS, checkoutFailure, loadRazorpay, POLL_DELAYS_MS, pollUntilSettled } from '@/lib/razorpayCheckout';
import type { CheckoutState, Report } from '@/lib/types';
import { colors } from '@/theme/tokens';

type Outcome = { state: CheckoutState; report: Report };

/**
 * One-time purchase of one report (Razorpay Orders), for subscribers. Same confirmation model as the
 * subscription: verify right after checkout, then status polls; the Razorpay webhook is the fallback and also
 * starts generating the report when the app is closed straight after paying.
 * On success the report is generating → the processing screen.
 */
export const useReportPurchase = (reportId: string) => {
  const [busy, setBusy] = useState(false);

  const poll = (orderId: string, paymentId: string | null, delays: number[]) =>
    pollUntilSettled<Outcome>(() => api.reportOrderStatus(reportId, orderId, paymentId), delays, (r) => cacheReport(r.report));

  const finish = (outcome: Outcome | null, purchase: { amount: number; orderId: string; reportType: string }) => {
    if (outcome) cacheReport(outcome.report);
    if (outcome?.state === 'confirmed') {
      analytics.logReportPurchase(purchase);
      toast.success('Your report is unlocked!');
      router.replace(outcome.report.status === 'complete' ? `/report/${reportId}` : `/report/${reportId}/processing`);
      return true;
    }
    if (outcome?.state === 'failed') {
      appAlert({ title: 'Payment not completed', message: 'Your payment did not go through. Please try again.' });
      return false;
    }
    appAlert({
      title: 'Confirming your payment',
      message: 'Your payment is being confirmed with the bank. Your report unlocks automatically within a few minutes.',
    });
    return false;
  };

  const purchase = async (): Promise<boolean> => {
    const Razorpay = loadRazorpay();
    if (!Razorpay) {
      appAlert({ title: 'Payments unavailable', message: 'Razorpay needs the Ankveda development build. It does not run inside Expo Go.' });
      return false;
    }

    setBusy(true);
    let orderId: string | null = null;
    let details = { amount: 0, orderId: '', reportType: '' };
    try {
      const session = await api.createReportOrder(reportId);
      orderId = session.orderId;
      details = { amount: session.amountInPaise / 100, orderId: session.orderId, reportType: session.description };
      analytics.logReportCheckout(details);
      const result = await Razorpay.open({
        key: session.keyId,
        order_id: session.orderId,
        amount: session.amountInPaise,
        currency: session.currency,
        name: 'Ankveda',
        description: session.description,
        prefill: { contact: session.phone },
        theme: { color: colors.card },
      });
      const paymentId = result.razorpay_payment_id;
      let outcome: Outcome | null = null;
      try {
        outcome = await api.verifyReportOrder(reportId, {
          orderId: result.razorpay_order_id ?? session.orderId,
          paymentId,
          signature: result.razorpay_signature,
        });
        cacheReport(outcome.report);
      } catch (error) {
        // A bad signature is final; anything else (network) → fall through to polling.
        if (error instanceof ApiError && error.status === 400) throw error;
      }
      if (!outcome || outcome.state === 'pending') outcome = (await poll(session.orderId, paymentId, POLL_DELAYS_MS)) ?? outcome;
      return finish(outcome, details);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'subscription_required') {
          // The plan ended since this screen opened: subscribe first, then come back to this report.
          router.push({ pathname: '/paywall', params: { reportId } });
          return false;
        }
        if (error.code === 'already_purchased') {
          const { report } = await api.report(reportId).catch(() => ({ report: null }));
          if (report) {
            cacheReport(report);
            router.replace(`/report/${reportId}`);
          }
          return true;
        }
        appAlert({ title: 'Unlock report', message: error.message });
        return false;
      }
      const { cancelled, description } = checkoutFailure(error);
      // Checkout reported an error or cancel, but the money may still have moved: ask before giving up.
      if (orderId) {
        const outcome = await poll(orderId, null, cancelled ? CANCEL_CHECK_DELAYS_MS : POLL_DELAYS_MS);
        if (outcome?.state === 'confirmed') return finish(outcome, details);
      }
      if (!cancelled) {
        appAlert({ title: 'Payment not completed', message: description ?? 'Your payment did not go through. Please try again.' });
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { purchase, busy };
};
