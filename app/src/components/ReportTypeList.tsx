import { StyleSheet, View } from 'react-native';

import { NumberedRow } from '@/components/Cards';
import { REPORT_TYPES } from '@/lib/report-types';
import type { ReportType } from '@/lib/types';

type Props = {
  onSelect: (type: ReportType) => void;
  /** Optional badge per type ("Included", "₹99"…). */
  badgeFor?: (type: ReportType) => string | undefined;
  /** Rows after the report types (e.g. the Astrologer row on "Choose report"). */
  children?: React.ReactNode;
};

/** The seven report types as numbered rows — shared by "Pick your report" (onboarding) and "Choose report". */
export const ReportTypeList = ({ onSelect, badgeFor, children }: Props) => (
  <View style={styles.list}>
    {REPORT_TYPES.map((r) => (
      <NumberedRow key={r.type} index={r.index} title={r.title} subtitle={r.tagline} badge={badgeFor?.(r.type)} onPress={() => onSelect(r.type)} />
    ))}
    {children}
  </View>
);

const styles = StyleSheet.create({
  list: { marginTop: 31, gap: 11 },
});
