import { BlurTargetView, BlurView } from 'expo-blur';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useRef, type ComponentRef } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/AppText';
import { LinkButton, PrimaryButton } from '@/components/Buttons';
import { Card } from '@/components/Cards';
import { Heading } from '@/components/Heading';
import { Loader } from '@/components/Loader';
import { LockBadge } from '@/components/LockedPanel';
import { Screen } from '@/components/Screen';
import { usePremiumCheckout } from '@/hooks/usePremiumCheckout';
import { goHome, goReports } from '@/lib/navigation';
import { useFeaturedPlan, useIncludedType, useMe, useReport, useReportPricing } from '@/lib/queries';
import { getReportType, isIncludedReportType, PREVIEW_SECTIONS, shortReportTitle } from '@/lib/report-types';
import { formatRupees } from '@/lib/format';
import { colors } from '@/theme/tokens';

/**
 * 15 · Report — locked preview for users without an active plan (they see only the first section).
 * Every report needs the plan first: reports of the user's included type then open straight away; other types go on to their
 * one-time unlock. A report bought earlier (or already written) is kept and opens again once they subscribe.
 */
export default function LockedPreview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const report = useReport(id);
  const plan = useFeaturedPlan();
  const reportPricing = useReportPricing();
  const includedType = useIncludedType();
  const me = useMe();
  const { checkout, busy } = usePremiumCheckout(id);
  const blurTarget = useRef<ComponentRef<typeof View>>(null);
  const data = report.data;
  const config = getReportType(data?.type);
  const [first, ...hidden] = PREVIEW_SECTIONS;

  // Subscribed meanwhile (e.g. from the paywall): this screen no longer applies.
  if (data && data.access !== 'subscription_required') return <Redirect href={`/report/${id}`} />;

  const price = plan.data
    ? formatRupees(plan.data.trialDays > 0 && plan.data.trialPriceInPaise > 0 ? plan.data.trialPriceInPaise : plan.data.priceInPaise)
    : '';
  const kept = !!data && (data.purchased || data.status === 'complete');
  const included = !!data && isIncludedReportType(data.type, includedType);
  // Never paid yet: starting the plan from THIS report makes its type the included one, so it unlocks.
  const becomesIncluded = !!data && !included && me.data?.includedReportLocked === false;
  const reportPrice = reportPricing.data?.enabled ? formatRupees(reportPricing.data.priceInPaise) : null;
  const note = kept
    ? 'Your report is saved. Renew your plan to read it again.'
    : included
      ? `${shortReportTitle(data.type)} reports are included in your plan.`
      : becomesIncluded
        ? `Start your plan here and ${shortReportTitle(data.type).toLowerCase()} reports become included in it.`
        : reportPrice
          ? `Start your plan, then unlock this report for ${reportPrice}.`
          : 'Your full reading stays locked until you unlock it.';
  const cta = kept ? 'Renew my plan' : included || becomesIncluded ? 'Unlock my report' : 'Start my plan';

  return (
    <Screen
      headerAction={{ label: 'Reports', onPress: goReports }}
      footer={
        <>
          <PrimaryButton
            label={price ? `${cta} · ${price}` : cta}
            onPress={() => (plan.data ? void checkout(plan.data) : router.push({ pathname: '/paywall', params: { reportId: id } }))}
            loading={busy}
          />
          <LinkButton label="Continue to Home" onPress={goHome} size={13} />
        </>
      }
    >
      <Heading
        eyebrow="Report preview · Locked"
        title={kept ? 'Your report is\nsafe with us.' : 'Your story is\nwaiting for you.'}
        subtitle="A glimpse of what your reading explores."
      />

      {report.isLoading ? (
        <Loader size="md" style={{ marginTop: 24 }} />
      ) : (
        <View style={styles.body}>
          <AppText variant="cardTitle" color={colors.gold} style={styles.typeTitle}>
            {config?.title ?? 'Your report'}
          </AppText>
          <Card style={styles.card}>
            <AppText variant="cardTitle" style={{ fontSize: 25, lineHeight: 27 }}>
              Inside your personal reading
            </AppText>
            <PreviewItem index="01" title={first.title} body={first.body} />

            <View style={styles.lockedArea}>
              <BlurTargetView ref={blurTarget} style={styles.lockedItems}>
                {hidden.map((s, i) => (
                  <PreviewItem key={s.title} index={String(i + 2).padStart(2, '0')} title={s.title} body={s.body} />
                ))}
              </BlurTargetView>
              <BlurView
                blurTarget={blurTarget}
                intensity={18}
                tint="dark"
                blurMethod="dimezisBlurViewSdk31Plus"
                style={StyleSheet.absoluteFill}
              />
              <View style={styles.lockCentre} pointerEvents="none">
                <LockBadge />
              </View>
            </View>
          </Card>
          <AppText variant="small" align="center">
            {note}
          </AppText>
        </View>
      )}
    </Screen>
  );
}

const PreviewItem = ({ index, title, body }: { index: string; title: string; body: string }) => (
  <View style={styles.item}>
    <AppText variant="label" style={{ fontSize: 14 }}>
      {`${index}   ${title}`}
    </AppText>
    <AppText variant="small" style={{ fontSize: 13 }}>
      {body}
    </AppText>
  </View>
);

const styles = StyleSheet.create({
  body: { marginTop: 32, gap: 24 },
  typeTitle: { fontSize: 28, lineHeight: 30 },
  card: { paddingHorizontal: 20, paddingVertical: 22, gap: 19 },
  item: { gap: 6 },
  lockedArea: { borderRadius: 8, overflow: 'hidden' },
  lockedItems: { gap: 12, opacity: 0.7 },
  lockCentre: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
