import { formatRupees } from '@/lib/format';
import { getReportType } from '@/lib/report-types';
import type { Report } from '@/lib/types';

export const reportTitle = (report: Report) => getReportType(report.type)?.title ?? 'Your report';

/** One line under a report in lists — follows access first (plan / purchase), then generation state. */
export const reportStatusLine = (report: Report): string => {
  if (report.access === 'subscription_required') {
    return report.purchased || report.status === 'complete'
      ? 'Saved · renew your plan to read it'
      : 'Preview · start your plan to unlock';
  }
  if (report.access === 'purchase_required') {
    return report.priceInPaise !== undefined
      ? `Unlock this report for ${formatRupees(report.priceInPaise)}`
      : 'Preview, progress & your personal insights';
  }
  switch (report.status) {
    case 'complete':
      return report.content?.headline
        ? `${report.input.fullName ?? 'Your reading'} · ${report.content.headline}`
        : 'Your personal reading is ready';
    case 'processing':
      return 'Your numbers are coming together…';
    case 'failed':
      return 'Something went wrong · tap to retry';
    default:
      return 'Unlocked · tap to reveal your report';
  }
};

/** Short badge for the featured report card. */
export const reportBadge = (report: Report): string => {
  if (report.access === 'subscription_required') return 'Locked';
  if (report.access === 'purchase_required') {
    return report.priceInPaise !== undefined ? formatRupees(report.priceInPaise) : 'Locked';
  }
  switch (report.status) {
    case 'complete':
      return 'Ready';
    case 'processing':
      return 'Preparing';
    case 'failed':
      return 'Retry';
    default:
      return 'Reveal';
  }
};
