import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { AppText } from '@/components/AppText';
import { borderWidth, colors, fonts } from '@/theme/tokens';

const LABELS: Record<string, string> = {
  home: 'Home',
  chat: 'Chat',
  reports: 'Reports',
  daily: 'Daily',
  profile: 'Profile',
};

const ICON_SIZE = 24;

/** Outline icon for each tab, drawn in the tab's current colour. */
const TabIcon = ({ name, color }: { name: string; color: string }) => {
  const stroke = { stroke: color, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;
  return (
    <Svg width={ICON_SIZE} height={ICON_SIZE} viewBox="0 0 24 24">
      {name === 'home' && (
        <>
          <Path d="M3.5 10.5 12 3.5l8.5 7V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z" {...stroke} />
          <Path d="M9.5 20.5v-6h5v6" {...stroke} />
        </>
      )}
      {name === 'chat' && (
        <Path
          d="M20.5 11.5c0 4.14-3.8 7.5-8.5 7.5-1.3 0-2.53-.26-3.63-.72L3.5 19.5l1.2-3.6A6.9 6.9 0 0 1 3.5 11.5C3.5 7.36 7.3 4 12 4s8.5 3.36 8.5 7.5z"
          {...stroke}
        />
      )}
      {name === 'reports' && (
        <>
          <Path d="M6.5 3.5h11A1.5 1.5 0 0 1 19 5v14a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z" {...stroke} />
          <Path d="M8.5 8h7M8.5 12h7M8.5 16h4" {...stroke} />
        </>
      )}
      {name === 'daily' && (
        <>
          <Circle cx={12} cy={12} r={4} {...stroke} />
          <Path
            d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.28 5.28l1.42 1.42M17.3 17.3l1.42 1.42M5.28 18.72l1.42-1.42M17.3 6.7l1.42-1.42"
            {...stroke}
          />
        </>
      )}
      {name === 'profile' && (
        <>
          <Circle cx={12} cy={8} r={4} {...stroke} />
          <Path d="M4.5 20.5c0-3.87 3.36-6.5 7.5-6.5s7.5 2.63 7.5 6.5" {...stroke} />
        </>
      )}
    </Svg>
  );
};

/** Docked tab bar: an outline icon above each tab's name; the active tab is gold and bold. */
export const TabBar = ({ state, navigateToTab, insets }: BottomTabBarProps) => (
  <View style={styles.wrap} pointerEvents="box-none">
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 8) }]} accessibilityRole="tablist">
      {state.routes.map((route, index) => {
        const focused = state.index === index;
        const label = LABELS[route.name] ?? route.name;
        const tint = focused ? colors.gold : colors.muted;
        return (
          <Pressable
            key={route.key}
            onPress={() => {
              if (!focused) navigateToTab(route.key);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={label}
            style={({ pressed }) => [styles.tab, pressed && !focused && styles.pressed]}
          >
            <TabIcon name={route.name} color={tint} />
            <AppText style={[styles.label, focused && styles.labelActive]}>{label}</AppText>
          </Pressable>
        );
      })}
    </View>
  </View>
);

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bar: {
    flexDirection: 'row',
    backgroundColor: colors.navBackground,
    borderTopWidth: borderWidth,
    borderTopColor: colors.border,
    paddingTop: 8,
  },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4 },
  pressed: { opacity: 0.7 },
  label: { fontFamily: fonts.sansRegular, fontSize: 11, lineHeight: 16, color: colors.muted },
  labelActive: { fontFamily: fonts.sansBold, color: colors.gold },
});
