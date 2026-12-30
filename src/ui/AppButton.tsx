import React from 'react';
import { Pressable, StyleSheet, Text, type TextStyle, type ViewStyle } from 'react-native';

// The one button used on every screen. Colour meaning (user decision,
// 2026-12-20, "B案"):
//   primary: blue background, white text  (実行・追加・選択・保存など主操作)
//   cancel:  white background, blue text, blue border (キャンセル・戻る・閉じる)
//   danger:  red background, white text   (削除・クリア)
// The variant is inferred from the title so a new button cannot silently
// get the wrong colour; pass variant explicitly to override.
export type AppButtonVariant = 'primary' | 'cancel' | 'danger';

const DANGER_WORDS = ['削除', 'クリア', 'リセット'];
const CANCEL_WORDS = ['キャンセル', '戻る', '閉じる', '途中終了', '撮り直し', 'やめる'];

export function buttonVariantForTitle(title: string): AppButtonVariant {
  if (DANGER_WORDS.some((w) => title.includes(w))) return 'danger';
  if (CANCEL_WORDS.some((w) => title.includes(w))) return 'cancel';
  return 'primary';
}

const COLORS: Record<AppButtonVariant, { bg: string; fg: string; border?: string; disabledBg: string; disabledFg: string; disabledBorder?: string }> = {
  primary: { bg: '#2196f3', fg: '#ffffff', disabledBg: '#b0bec5', disabledFg: '#eceff1' },
  cancel: { bg: '#ffffff', fg: '#1976d2', border: '#1976d2', disabledBg: '#ffffff', disabledFg: '#b0bec5', disabledBorder: '#b0bec5' },
  danger: { bg: '#d32f2f', fg: '#ffffff', disabledBg: '#ef9a9a', disabledFg: '#ffebee' },
};

export function AppButton({ title, onPress, disabled, variant, style, textStyle }: {
  title: string;
  onPress?: () => void;
  disabled?: boolean;
  variant?: AppButtonVariant;
  // Layout override for the caller (e.g. flex:1 for equal-width rows).
  style?: ViewStyle;
  // Label override for the caller (e.g. smaller font in narrow rows).
  textStyle?: TextStyle;
}) {
  const colors = COLORS[variant ?? buttonVariantForTitle(title)];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: disabled ? colors.disabledBg : colors.bg, borderWidth: colors.border ? 1.5 : 0, borderColor: disabled ? colors.disabledBorder : colors.border, opacity: pressed && !disabled ? 0.75 : 1 },
        style,
      ]}
    >
      <Text style={[styles.text, { color: disabled ? colors.disabledFg : colors.fg }, textStyle]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 40,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 1,
  },
  text: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
});
