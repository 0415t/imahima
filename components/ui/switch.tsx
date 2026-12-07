import { Image } from 'expo-image';
import { Platform, Pressable, StyleSheet, type ViewStyle, type StyleProp } from 'react-native';

import { DesignTokens } from '@/constants/design-tokens';

const switchAssets = {
  on: require('@/assets/figma/ui-kit/switch-on.svg'),
  off: require('@/assets/figma/ui-kit/switch-off.svg'),
};

export type SwitchProps = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

export function Switch({ value, onValueChange, disabled = false, accessibilityLabel, style }: SwitchProps) {
  const onPress = () => {
    if (!disabled) onValueChange(!value);
  };
  const onKeyDown = (event: {
    key?: string;
    nativeEvent?: { key?: string };
    preventDefault(): void;
  }) => {
    const key = event.nativeEvent?.key ?? event.key;
    if (key !== ' ' && key !== 'Spacebar') return;
    event.preventDefault();
    if (!disabled) onValueChange(!value);
  };

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={onPress}
      {...(Platform.OS === 'web' ? { onKeyDown } : {})}
      style={[styles.switch, disabled ? styles.disabled : undefined, style]}>
      <Image
        accessible={false}
        contentFit="fill"
        source={value ? switchAssets.on : switchAssets.off}
        style={styles.image}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  switch: { width: DesignTokens.sizes.switchWidth, height: DesignTokens.sizes.switchHeight },
  image: { width: DesignTokens.sizes.switchWidth, height: DesignTokens.sizes.switchHeight },
  disabled: { opacity: 0.5 },
});
