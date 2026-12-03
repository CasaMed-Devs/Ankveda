import { Redirect, router } from 'expo-router';
import { StyleSheet } from 'react-native';

import { AppText } from '@/components/AppText';
import { Heading } from '@/components/Heading';
import { ReportTypeList } from '@/components/ReportTypeList';
import { Screen } from '@/components/Screen';
import { useMe } from '@/lib/queries';

/**
 * Onboarding · Pick your report — right after "About you". The type picked here becomes the one included in
 * the user's plan (unlimited reports of it); every other type is a one-time purchase. Picking opens the
 * report's form; the pick is saved (for good) only when the user taps Generate there, so going back lets
 * them choose again. No skip.
 */
export default function PickReport() {
  const me = useMe();

  // Already picked (e.g. back-navigated here, or picked on another device): this step is done.
  if (me.data?.includedReportType) return <Redirect href="/home" />;

  return (
    <Screen>
      <Heading
        eyebrow="Your first reading"
        title={'Which reading\ncalls to you?'}
        subtitle="Pick one. It becomes the report included in your plan — as many as you like."
      />
      <ReportTypeList
        onSelect={(type) => router.push({ pathname: '/report/new/[type]', params: { type, pick: '1' } })}
      />
      <AppText variant="small" align="center" style={styles.note}>
        Other reports can be unlocked one by one later.
      </AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { marginTop: 28 },
});
