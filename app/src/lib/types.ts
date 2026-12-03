// API contract shared with backend/src/types.ts — keep both in sync.

export type ReportType = 'name' | 'phone' | 'birthdate' | 'compatibility' | 'career' | 'future' | 'car';
export type ReportStatus = 'locked' | 'processing' | 'complete' | 'failed';
export type ReportStage = 'received' | 'numbers' | 'writing' | 'done';

export type ReportInput = {
  fullName?: string;
  dob?: string;
  phone?: string;
  partnerName?: string;
  partnerDob?: string;
  careerFocus?: string;
  period?: '3m' | '6m' | '12m';
  carNumber?: string;
};

export type ReportNumber = { label: string; value: string };
export type ReportSection = { eyebrow?: string; title: string; body: string };

export type ReportContent = {
  headline: string;
  traits: string;
  primary: { label: string; value: string; calculation: string };
  numbers: ReportNumber[];
  sections: ReportSection[];
  basis: string;
};

/**
 * Who can read the report right now (computed by the server on every read):
 *  open                  — readable / can be generated
 *  subscription_required — no active plan: every report is locked, bought ones too (they come back on subscribing)
 *  purchase_required     — subscribed, but this type is a one-time purchase (only the user's includedReportType is included)
 */
export type ReportAccess = 'open' | 'subscription_required' | 'purchase_required';

export type Report = {
  id: string;
  type: ReportType;
  /** Generation state. `content` is only sent when access is 'open'. */
  status: ReportStatus;
  stage: ReportStage;
  input: ReportInput;
  content?: ReportContent;
  saved: boolean;
  createdAt: number;
  error?: string;
  access: ReportAccess;
  /** Bought with a one-time purchase (kept while the plan is inactive). */
  purchased: boolean;
  /** One-time price — only when access is 'purchase_required' and buying is switched on. */
  priceInPaise?: number;
};

/** Price of one report that is not included in the plan (admin-editable). */
export type ReportPricing = { priceInPaise: number; enabled: boolean };

/** Razorpay Checkout for one report (Orders API). */
export type ReportCheckoutSession = {
  keyId: string;
  orderId: string;
  amountInPaise: number;
  currency: 'INR';
  description: string;
  phone: string;
};

export type Entitlement = {
  active: boolean;
  status: 'none' | 'created' | 'authenticated' | 'active' | 'pending' | 'halted' | 'cancelled' | 'completed' | 'expired';
  planId?: string;
  planName?: string;
  subscriptionId?: string;
  currentPeriodEnd?: number;
  cancelAtPeriodEnd?: boolean;
};

export type User = {
  id: string;
  phone: string;
  fullName?: string;
  dob?: string;
  /** "HH:mm", asked for in chat by astrologers who need it. */
  birthTime?: string;
  birthPlace?: string;
  entitlement: Entitlement;
  /** False once this account has used the trial (trial is once per account). Missing on older servers = true. */
  trialEligible?: boolean;
  /**
   * The report type included in the plan (unlimited reports of it), picked once after "About you" — final.
   * null = not picked yet → the app shows "Pick your report". Missing (older server) = don't ask.
   */
  includedReportType?: ReportType | null;
  /**
   * True once the account has paid (trial, plan or grant): the included type is frozen. While false, buying the
   * trial from a report makes THAT report's type the included one (it unlocks).
   */
  includedReportLocked?: boolean;
};

export type PlanPeriod = 'daily' | 'weekly' | 'monthly' | 'yearly';

export type Plan = {
  id: string;
  name: string;
  priceInPaise: number;
  period: PlanPeriod;
  interval: number;
  trialDays: number;
  trialPriceInPaise: number;
};

export type HomeSummary = {
  locked: boolean;
  birthNumber?: number;
  birthTitle?: string;
  /** Today's guidance message; null while today's report is still being prepared. */
  birthMessage?: string | null;
  dailyPending?: boolean;
};

export type Daily = {
  date: string;
  luckyNumber: string;
  luckyTime: string;
  theme: string;
  title: string;
  message: string;
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'astrologer';
  text: string;
  createdAt: number;
};

/** A detail an astrologer needs before chatting (birth time, place, partner's birth details…). */
export type RequiredInput = { key: string; label: string; example?: string; required: boolean };

export type Astrologer = {
  id: string;
  name: string;
  speciality: string;
  about: string;
  city: string;
  age: number;
  photoUrl: string;
  greeting: string;
  openers: string[];
  requiredInputs: RequiredInput[];
};

export type ConversationSummary = {
  astrologerId: string;
  lastMessage: { role: 'user' | 'astrologer'; text: string; createdAt: number } | null;
  messageCount: number;
  updatedAt: number;
};

/** One page of chat history, oldest → newest. `nextCursor` loads older messages. */
export type ChatPage = {
  locked: boolean;
  /** Required inputs still missing (see RequiredInput.key). */
  missing: string[];
  messages: ChatMessage[];
  nextCursor: number | null;
  hasMore: boolean;
};

export type CheckoutSession = {
  keyId: string;
  subscriptionId: string;
  planName: string;
  description: string;
  phone: string;
  /** Re-purchase after a cancelled trial: the first charge is taken at this time (ms), not now. */
  billingStartsAt?: number | null;
};

/** Result of checking a checkout: keep polling while 'pending'. */
export type CheckoutState = 'pending' | 'confirmed' | 'failed';

/**
 * GST tax invoice for one trial, subscription or report payment — mirrors backend/src/services/invoice.ts
 * (kept in sync by hand). Money in rupees; instants as ISO strings. Computed by the backend.
 */
export type Invoice = {
  id: string;
  invoiceNumber: string;
  type: 'trial' | 'monthly' | 'report';
  description: string;
  status: 'paid';
  paymentId: string;
  subscriptionId: string | null;
  paymentMethod: string | null;
  paidAt: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  amount: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  halfGstRatePercent: number;
  customer: { name: string | null; phoneNumber: string };
  appName: string;
  sac: { code: string; description: string };
  seller: {
    brandName: string;
    legalName: string;
    addressLines: readonly string[];
    gstin: string;
    state: string;
    stateCode: string;
    supportEmail: string;
  };
};
