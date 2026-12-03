import type { CheckoutState } from '@/lib/types';

/** Shared by the subscription checkout (useSubscribe) and the one-time report checkout (useReportPurchase). */

export type RazorpayModule = typeof import('react-native-razorpay').default;

// Loaded lazily: the native module is only present in a development/production build, not Expo Go.
export const loadRazorpay = (): RazorpayModule | null => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- must stay lazy (native module may be absent)
    return (require('react-native-razorpay') as { default: RazorpayModule }).default;
  } catch {
    return null;
  }
};

// Razorpay Android: 0 = PAYMENT_CANCELED. Other codes (2 network, 3 invalid options…) are real errors.
export const USER_CANCELLED_CODES = new Set([0]);

/** Delays between status polls (ms): ~60 s in total. The Razorpay webhook completes the purchase after that. */
export const POLL_DELAYS_MS = [2000, 2000, 3000, 3000, 5000, 5000, 5000, 5000, 10000, 10000, 10000];
/** After a "cancelled" checkout only a quick check: UPI apps sometimes report cancel after paying. */
export const CANCEL_CHECK_DELAYS_MS = [1500];

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What Razorpay Checkout rejects with. */
export const checkoutFailure = (error: unknown) => {
  const failure = error as { code?: number; description?: string };
  return { cancelled: USER_CANCELLED_CODES.has(failure.code ?? -1), description: failure.description };
};

/**
 * Polls the backend (which fetches the checkout live from Razorpay) until it is confirmed or failed.
 * Network errors while polling are ignored: the next attempt, or the webhook, catches up.
 */
export const pollUntilSettled = async <T extends { state: CheckoutState }>(
  check: () => Promise<T>,
  delays: number[],
  onResult?: (result: T) => void,
): Promise<T | null> => {
  let last: T | null = null;
  for (const delay of delays) {
    await wait(delay);
    try {
      last = await check();
      onResult?.(last);
      if (last.state !== 'pending') return last;
    } catch {
      // keep polling
    }
  }
  return last;
};
