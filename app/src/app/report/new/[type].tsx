import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { PrimaryButton } from '@/components/Buttons';
import { InfoCard } from '@/components/Cards';
import { DateField, OptionField, PhoneField, TextField } from '@/components/Fields';
import { Heading } from '@/components/Heading';
import { FooterNote, Screen } from '@/components/Screen';
import { appAlert } from '@/components/AppAlert';
import { ApiError } from '@/lib/api';
import { keys, queryClient, useCreateReport, useMe } from '@/lib/queries';
import { FIELD_LABELS, getReportType, PERIOD_OPTIONS, shortReportTitle, type ReportField } from '@/lib/report-types';
import type { ReportInput } from '@/lib/types';
import { colors } from '@/theme/tokens';

type Errors = Partial<Record<ReportField, string>>;

const validate = (fields: ReportField[], input: ReportInput): Errors => {
  const errors: Errors = {};
  for (const field of fields) {
    const value = (input[field] ?? '').trim();
    switch (field) {
      case 'fullName':
      case 'partnerName':
        if (value.length < 2) errors[field] = 'Please enter a full name.';
        break;
      case 'dob':
      case 'partnerDob':
        if (!value) errors[field] = 'Enter a valid date (DD / MM / YYYY).';
        break;
      case 'phone':
        if (!/^\d{10}$/.test(value)) errors[field] = 'Enter 10 digits, without the country code.';
        break;
      case 'carNumber':
        if (!/^[A-Z0-9]{4,12}$/.test(value)) errors[field] = 'Enter the vehicle number, e.g. MH12AB1234.';
        break;
      default:
        break;
    }
  }
  return errors;
};

/**
 * 08–13 (+ Car) · Report details form, driven by the report type config.
 * `pick=1`: opened from "Pick your report" (onboarding) — Generate also makes this type the one included in
 * the plan (final, saved by the server with the report), then the trial paywall opens for this report.
 */
export default function ReportForm() {
  const { type, pick } = useLocalSearchParams<{ type: string; pick?: string }>();
  const isPick = pick === '1';
  const config = getReportType(type);
  const me = useMe();
  const create = useCreateReport();

  // Prefilled from the saved profile (name, date of birth, own phone for the phone report).
  const profileInput = (): ReportInput => ({
    fullName: me.data?.fullName ?? '',
    dob: me.data?.dob ?? '',
    phone: config?.type === 'phone' ? (me.data?.phone ?? '') : '',
  });
  const [input, setInput] = useState<ReportInput>(() => ({ ...profileInput(), period: '12m' }));
  const [errors, setErrors] = useState<Errors>({});

  // If the profile arrives after the screen opened, fill only the fields the user hasn't typed in.
  const [prefilledFor, setPrefilledFor] = useState(me.data?.id);
  if (me.data && prefilledFor !== me.data.id) {
    setPrefilledFor(me.data.id);
    const profile = profileInput();
    setInput((prev) => ({
      ...prev,
      fullName: prev.fullName || profile.fullName,
      dob: prev.dob || profile.dob,
      phone: prev.phone || profile.phone,
    }));
  }

  if (!config) return <Redirect href="/report/choose" />;

  const set = <K extends ReportField>(field: K, value: ReportInput[K]) => {
    setInput((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const submit = () => {
    const found = validate(config.fields, input);
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;

    const payload: ReportInput = {};
    for (const field of config.fields) {
      const value = input[field];
      if (value) (payload as Record<string, string>)[field] = value.trim();
    }
    create.mutate(
      { type: config.type, input: payload, pick: isPick },
      {
        onSuccess: ({ report }) => {
          if (isPick) {
            // Onboarding done: Home underneath (the picker is closed), the report's next step on top —
            // the trial paywall for this report, or the processing screen when the plan is already active.
            router.dismissAll();
            router.replace('/home');
            if (report.status === 'processing') router.push(`/report/${report.id}/processing`);
            else router.push({ pathname: '/paywall', params: { reportId: report.id } });
            return;
          }
          if (report.status === 'processing') router.replace(`/report/${report.id}/processing`);
          // Locked: the report screen routes to the preview (no plan) or the one-time unlock (not included).
          else router.replace(`/report/${report.id}`);
        },
        onError: (error) => {
          // Another type was already picked (e.g. on another device): the pick is final — go on with that one.
          if (isPick && error instanceof ApiError && error.code === 'pick_final') {
            void queryClient.invalidateQueries({ queryKey: keys.me });
            appAlert({ title: 'Your report is already chosen', message: error.message });
            router.dismissAll();
            router.replace('/home');
          }
        },
      },
    );
  };

  const label = (field: ReportField) => config.labels?.[field] ?? FIELD_LABELS[field];

  const renderField = (field: ReportField) => {
    switch (field) {
      case 'dob':
      case 'partnerDob':
        return (
          <DateField key={field} label={label(field)} value={input[field] ?? ''} onChange={(v) => set(field, v)} error={errors[field]} />
        );
      case 'phone':
        return (
          <PhoneField
            key={field}
            label={label(field)}
            value={input.phone ?? ''}
            onChangeText={(v) => set('phone', v)}
            error={errors.phone}
            showCountryCode={false}
          />
        );
      case 'period':
        return (
          <OptionField
            key={field}
            label={label(field)}
            value={input.period ?? '12m'}
            options={PERIOD_OPTIONS}
            onChange={(v) => set('period', v)}
          />
        );
      case 'carNumber':
        return (
          <TextField
            key={field}
            label={label(field)}
            value={input.carNumber ?? ''}
            onChangeText={(v) => set('carNumber', v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))}
            placeholder="MH12AB1234"
            autoCapitalize="characters"
            autoCorrect={false}
            error={errors.carNumber}
          />
        );
      case 'careerFocus':
        return (
          <TextField
            key={field}
            label={label(field)}
            value={input.careerFocus ?? ''}
            onChangeText={(v) => set('careerFocus', v)}
            placeholder="Growth in my current role"
            maxLength={120}
          />
        );
      default:
        return (
          <TextField
            key={field}
            label={label(field)}
            value={input[field] ?? ''}
            onChangeText={(v) => set(field, v)}
            placeholder={field === 'partnerName' ? 'Their full name' : 'Your full name'}
            autoCapitalize="words"
            maxLength={60}
            error={errors[field]}
          />
        );
    }
  };

  return (
    <Screen
      headerAction={{ label: isPick ? 'Change' : 'Reports', onPress: () => router.back() }}
      footer={
        <>
          {create.error ? (
            <FooterNote color={colors.danger}>
              {create.error instanceof ApiError ? create.error.message : 'Could not create your report. Please try again.'}
            </FooterNote>
          ) : isPick ? (
            <FooterNote>{`${shortReportTitle(config.type)} reports will be included in your plan.`}</FooterNote>
          ) : (
            <FooterNote>
              Your details stay private and secure.
            </FooterNote>
          )}
          <PrimaryButton label={isPick ? 'Generate my report' : config.cta} onPress={submit} loading={create.isPending} />
        </>
      }
    >
      <Heading eyebrow={config.eyebrow} title={config.heading} subtitle={config.subtitle} />
      <View style={styles.form}>
        {config.fields.map(renderField)}
        {config.info ? <InfoCard title="A reading made for you" body={config.info} /> : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { marginTop: 36, gap: 16 },
});
