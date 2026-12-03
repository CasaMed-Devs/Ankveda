import { Briefcase, Cake, Car, HeartHandshake, Phone, Telescope, Type, type LucideIcon } from 'lucide-react';

/**
 * Mirrors backend REPORT_TYPES / PAID_REPORT_TYPES (services/reportAccess.ts). Each user's plan includes ONE
 * type — the one they picked after About you (Name for accounts that subscribed before picking existed);
 * every other type is a one-time purchase, so any type can be paid.
 */
export type ReportType = 'name' | 'phone' | 'birthdate' | 'compatibility' | 'career' | 'future' | 'car';
export type PaidReportType = ReportType;

/** Report types that can be a one-time purchase — the ones an admin grant can unlock. */
export const PAID_REPORT_TYPES: { type: PaidReportType; label: string; icon: LucideIcon }[] = [
  { type: 'name', label: 'Name numerology', icon: Type },
  { type: 'phone', label: 'Phone number', icon: Phone },
  { type: 'birthdate', label: 'Birth date', icon: Cake },
  { type: 'compatibility', label: 'Compatibility', icon: HeartHandshake },
  { type: 'career', label: 'Career', icon: Briefcase },
  { type: 'future', label: 'Future', icon: Telescope },
  { type: 'car', label: 'Car number', icon: Car },
];

export const reportTypeLabel = (type: ReportType) => PAID_REPORT_TYPES.find((r) => r.type === type)?.label ?? type;
