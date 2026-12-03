import { router } from 'expo-router';
import { StyleSheet } from 'react-native';

import { AppText } from '@/components/AppText';
import { NumberedRow } from '@/components/Cards';
import { Heading } from '@/components/Heading';
import { ReportTypeList } from '@/components/ReportTypeList';
import { Screen } from '@/components/Screen';
import { REPORT_TYPES } from '@/lib/report-types';

/** 07 · Choose report — seven report types + Astrologer. */
export default function ChooseReport() {
  return (
    <Screen>
      <Heading
        eyebrow="Your numerology journey"
        title={'Where would you\nlike to begin?'}
        subtitle="Choose the numbers you want to explore."
      />
      <ReportTypeList onSelect={(type) => router.push({ pathname: '/report/new/[type]', params: { type } })}>
        <NumberedRow
          index={String(REPORT_TYPES.length + 1).padStart(2, '0')}
          title="Astrologer"
          subtitle="Chat 1:1 with an expert astrologer"
          onPress={() => router.navigate('/chat')}
        />
      </ReportTypeList>
      <AppText variant="small" align="center" style={styles.note}>
        Choose a report to personalise your reading.
      </AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { marginTop: 28 },
});
