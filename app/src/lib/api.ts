import { router } from 'expo-router';

import { useAuthStore } from '@/lib/auth-store';
import { API_URL } from '@/lib/config';
import type {
  Astrologer,
  ChatMessage,
  ChatPage,
  CheckoutSession,
  CheckoutState,
  ConversationSummary,
  Daily,
  HomeSummary,
  Invoice,
  Plan,
  Report,
  ReportCheckoutSession,
  ReportInput,
  ReportPricing,
  ReportType,
  User,
} from '@/lib/types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** The phone's IANA time zone (e.g. "Asia/Kolkata"), so astrologers know the user's local date and time. */
const deviceTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

const request = async <T>(method: Method, path: string, body?: unknown): Promise<T> => {
  if (!API_URL) throw new ApiError('Backend URL is not set. Check EXPO_PUBLIC_API_TARGET in app/.env.local.', 0, 'config');

  const token = useAuthStore.getState().token;
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('We could not reach Ankveda. Check your connection and try again.', 0, 'network');
  }

  const data = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (response.status === 401 && token) {
    await useAuthStore.getState().signOut();
  }
  // Profile missing name / date of birth: collect it before anything else.
  if (data.code === 'profile_incomplete') router.replace('/about-you');
  if (!response.ok) {
    throw new ApiError(data.error ?? 'Something went wrong. Please try again.', response.status, data.code);
  }
  return data as T;
};

export const api = {
  // `resend`: the user tapped Resend — the server tries the other SMS provider first.
  // provider "default" (with devCode) = no SMS could be sent; the verify screen fills the code in itself.
  requestOtp: (phone: string, resend = false) =>
    request<{ sent: boolean; delayed?: boolean; devCode?: string; provider?: 'default' }>('POST', '/auth/otp/request', resend ? { phone, resend: true } : { phone }),
  verifyOtp: (phone: string, code: string) =>
    request<{ token: string; user: User }>('POST', '/auth/otp/verify', { phone, code }),

  me: () => request<{ user: User }>('GET', '/me'),
  updateMe: (patch: { fullName?: string; dob?: string; birthTime?: string; birthPlace?: string }) => request<{ user: User }>('PUT', '/me', patch),
  /** Deletes the account from the app (data kept server-side); a running subscription is cancelled. */
  deleteAccount: () => request<{ deleted: true; billingCancelled: number }>('DELETE', '/me'),

  home: () => request<HomeSummary>('GET', '/home'),
  daily: () => request<{ locked: boolean; daily?: Daily }>('GET', '/daily'),

  /** Copy of a Meta event the app just logged (admin dashboard + server logs). Best-effort. */
  trackEvent: (payload: {
    event: string;
    params?: Record<string, string | number>;
    platform?: string;
    appVersion?: string;
    clientTime?: number;
  }) => request<{ ok: true; duplicate: boolean }>('POST', '/analytics/events', payload),
  /** The paywall plan and the one-time price of reports not included in it. */
  featuredPlan: () => request<{ plan: Plan | null; reportPricing?: ReportPricing }>('GET', '/plans/featured'),
  /** `reportId`: the report this trial is bought from — on the first purchase its type becomes the included one. */
  createSubscription: (planId: string, reportId?: string) =>
    request<CheckoutSession>('POST', '/subscriptions', { planId, ...(reportId ? { reportId } : {}) }),
  verifySubscription: (payload: { paymentId: string; subscriptionId: string; signature: string }) =>
    request<{ state: CheckoutState; user: User }>('POST', '/subscriptions/verify', payload),
  /** Polls the checkout live from Razorpay (the webhook is only the fallback). */
  subscriptionStatus: (subscriptionId: string, paymentId?: string | null) =>
    request<{ state: CheckoutState; user: User }>(
      'GET',
      `/subscriptions/${encodeURIComponent(subscriptionId)}/status${paymentId ? `?paymentId=${encodeURIComponent(paymentId)}` : ''}`,
    ),
  restorePurchases: () => request<{ user: User; restored: boolean }>('POST', '/subscriptions/restore'),
  cancelSubscription: () => request<{ user: User }>('POST', '/subscriptions/cancel'),

  /** `pick`: the "pick your report" step — this type becomes the one included in the plan (final). */
  createReport: (type: ReportType, input: ReportInput, pick?: boolean) =>
    request<{ report: Report; user?: User }>('POST', '/reports', { type, input, ...(pick ? { pick: true } : {}) }),
  reports: () => request<{ reports: Report[] }>('GET', '/reports'),
  report: (id: string) => request<{ report: Report }>('GET', `/reports/${id}`),
  generateReport: (id: string) => request<{ report: Report }>('POST', `/reports/${id}/generate`),
  saveReport: (id: string, saved: boolean) => request<{ report: Report }>('POST', `/reports/${id}/save`, { saved }),
  /** One-time purchase of one report (subscribers only). */
  createReportOrder: (id: string) => request<ReportCheckoutSession>('POST', `/reports/${id}/purchase`),
  verifyReportOrder: (id: string, payload: { orderId: string; paymentId: string; signature: string }) =>
    request<{ state: CheckoutState; report: Report }>('POST', `/reports/${id}/purchase/verify`, payload),
  reportOrderStatus: (id: string, orderId: string, paymentId?: string | null) =>
    request<{ state: CheckoutState; report: Report }>(
      'GET',
      `/reports/${id}/purchase/status?orderId=${encodeURIComponent(orderId)}${paymentId ? `&paymentId=${encodeURIComponent(paymentId)}` : ''}`,
    ),

  invoices: () => request<{ invoices: Invoice[] }>('GET', '/invoices'),

  astrologers: () => request<{ astrologers: Astrologer[] }>('GET', '/astrologers'),
  conversations: () => request<{ conversations: ConversationSummary[] }>('GET', '/chat/conversations'),
  chatMessages: (astrologerId: string, before?: number) =>
    request<ChatPage>(
      'GET',
      `/chat/${encodeURIComponent(astrologerId)}/messages${before !== undefined ? `?before=${before}` : ''}`,
    ),
  saveChatContext: (astrologerId: string, values: Record<string, string>) =>
    request<{ missing: string[] }>('PUT', `/chat/${encodeURIComponent(astrologerId)}/context`, { values }),
  sendChat: (astrologerId: string, text: string) =>
    request<{ messages: ChatMessage[] }>('POST', `/chat/${encodeURIComponent(astrologerId)}`, { text, timeZone: deviceTimeZone() }),
};
