import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/AppText';
import { LinkButton, PrimaryButton } from '@/components/Buttons';
import { Card } from '@/components/Cards';
import { Heading } from '@/components/Heading';
import { Loader } from '@/components/Loader';
import { PriceCard } from '@/components/PlanCard';
import { Screen } from '@/components/Screen';
import { useReportPurchase } from '@/hooks/useReportPurchase';
import { analytics } from '@/lib/analytics';
import { formatRupees } from '@/lib/format';
import { goReports } from '@/lib/navigation';
import { useGenerateReport, useReport } from '@/lib/queries';
import { getReportType, UNLOCK_BENEFITS } from '@/lib/report-types';
import { colors } from '@/theme/tokens';

/**
 * 14 · Unlock this report — the one-time report paywall (subscribers only).
 *  - purchase_required: pay once for this report (price set in the admin dashboard).
 *  - open, not generated yet (bought earlier, or a Name report made before subscribing): "Reveal my report".
 *  - subscription_required: the plan is not active → the locked preview, which offers the plan first.
 */
export default function UnlockReport() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const report = useReport(id);
  const { purchase, busy } = useReportPurchase(id);
  const generate = useGenerateReport();
  const data = report.data;
  const config = getReportType(data?.type);
  const buying = data?.access === 'purchase_required';

  useEffect(() => {
    if (buying && data) analytics.logViewContent('report', data.type);
  }, [buying, data?.type]); // eslint-disable-line react-hooks/exhaustive-deps

  if (report.isLoading || !data) {
    return (
      <Screen headerAction={{ label: 'Reports', onPress: goReports }}>
        <Loader size="md" style={{ marginTop: 56 }} />
      </Screen>
    );
  }
  if (data.access === 'subscription_required') return <Redirect href={`/report/${id}/preview`} />;
  if (data.access === 'open' && data.status === 'complete') return <Redirect href={`/report/${id}`} />;
  if (data.access === 'open' && data.status === 'processing') return <Redirect href={`/report/${id}/processing`} />;

  const reveal = () => generate.mutate(id, { onSuccess: () => router.replace(`/report/${id}/processing`) });
  const price = data.priceInPaise !== undefined ? formatRupees(data.priceInPaise) : null;

  return (
    <Screen
      headerAction={{ label: 'Reports', onPress: goReports }}
      footer={
        <>
          {!buying ? (
            <PrimaryButton label="Reveal my report" onPress={reveal} loading={generate.isPending} />
          ) : price ? (
            <PrimaryButton label={`Unlock this report · ${price}`} onPress={() => void purchase()} loading={busy} />
          ) : (
            <PrimaryButton label="Coming soon" onPress={() => undefined} disabled />
          )}
          <LinkButton label="Not now" onPress={goReports} size={13} />
        </>
      }
    >
      <Heading
        eyebrow="Your personalised report"
        title={'There’s more\nto your story.'}
        subtitle={buying ? 'Unlock this report with a one-time payment.' : 'Your report is ready to be written.'}
      />

      <View style={styles.body}>
        <Card style={styles.summary}>
          <AppText variant="cardTitle" color={colors.gold} style={styles.summaryTitle}>
            {config?.title ?? ' '}
          </AppText>
          <AppText variant="small" style={{ fontSize: 13 }}>
            {config?.tagline ?? ''}
          </AppText>
        </Card>

        <View style={styles.benefits}>
          {UNLOCK_BENEFITS.map((b) => (
            <View key={b} style={styles.benefit}>
              <AppText variant="label" style={styles.check}>
                ✓
              </AppText>
              <AppText variant="bodyCream">{b}</AppText>
            </View>
          ))}
        </View>

        {buying ? (
          price ? (
            <PriceCard title="One-time" price={price} note="This report only · No renewal · Yours while your plan is active" />
          ) : (
            <AppText variant="small" align="center">
              Unlocking reports will be available soon.
            </AppText>
          )
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { marginTop: 32, gap: 32 },
  summary: { paddingHorizontal: 17, paddingVertical: 15, gap: 10 },
  summaryTitle: { fontSize: 28, lineHeight: 30 },
  benefits: { gap: 22 },
  benefit: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  check: { fontSize: 15 },
});
