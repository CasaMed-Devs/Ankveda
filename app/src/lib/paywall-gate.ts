import { router } from 'expo-router';

import { api } from '@/lib/api';
import { keys, queryClient } from '@/lib/queries';
import type { User } from '@/lib/types';

/**
 * Whether to open the subscription paywall automatically: the user has no active plan (new, trial ended,
 * plan ended or cancelled) and a plan can be offered. Shown after "About you" and on every app open; it is
 * soft — the user can close it and look around (everything paid stays locked).
 */
export const shouldAutoShowPaywall = async (user: User | null | undefined) => {
  if (!user || user.entitlement.active) return false;
  try {
    const { plan } = await queryClient.fetchQuery({ queryKey: keys.plan, queryFn: api.featuredPlan });
    return !!plan;
  } catch {
    return false; // offline / server down: don't block the app on a paywall that cannot load
  }
};

/** Home, with the paywall on top when it should be shown (closing it lands on Home). */
export const goHomeWithPaywall = (showPaywall: boolean) => {
  router.replace('/home');
  if (showPaywall) router.push('/paywall');
};
