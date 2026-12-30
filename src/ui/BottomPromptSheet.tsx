import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

export interface BottomPromptSheetProps {
  visible: boolean;
  title?: string;
  subtitle?: string;
  message: string;
  buttons: string[];
  showCancel?: boolean;
  cancelLabel?: string;
  landscape?: boolean;
  onPressButton: (label: string, index: number) => void;
  onCancel: () => void;
}

type ButtonTone = 'primary' | 'danger' | 'neutral' | 'outline';

function buttonTone(label: string): ButtonTone {
  if (/NG|不合格|中止|中断|失敗|エラー/i.test(label)) return 'danger';
  if (/スキップ|再試行|やり直し|再撮像|スキップ/i.test(label)) return 'neutral';
  if (/OK|合格|次へ|撮像|実行|確認|はい/i.test(label)) return 'primary';
  return 'outline';
}

/**
 * Non-blocking bottom sheet prompt shared by the `wait` block and the
 * USB-debugging-only `POST /prompt` API. Uses `pointerEvents="box-none"`
 * so the camera preview and app controls above the sheet stay visible
 * and interactive, and can be collapsed to a single bar when testing
 * controls near the bottom of the screen.
 */
export function BottomPromptSheet({
  visible,
  title,
  subtitle,
  message,
  buttons,
  showCancel = true,
  cancelLabel = '途中終了',
  landscape = false,
  onPressButton,
  onCancel,
}: BottomPromptSheetProps) {
  const [collapsed, setCollapsed] = useState(false);

  // Re-expand whenever a new prompt message arrives.
  useEffect(() => {
    if (visible) setCollapsed(false);
  }, [visible, title, subtitle, message]);

  if (!visible) return null;

  const heading = title?.trim() || '確認';

  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <View style={[styles.sheet, landscape && styles.sheetLandscape]}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={styles.title} numberOfLines={1}>{heading}</Text>
            {subtitle ? <Text style={styles.subtitle} numberOfLines={1}>{subtitle}</Text> : null}
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => setCollapsed((c) => !c)}
            style={styles.collapseBtn}
          >
            <Text style={styles.collapseBtnText}>{collapsed ? '開く ▲' : '折りたたむ ▼'}</Text>
          </Pressable>
        </View>

        {!collapsed ? (
          <>
            <ScrollView style={[styles.messageScroll, landscape && styles.messageScrollLandscape]}>
              <Text style={styles.message}>{message}</Text>
            </ScrollView>
            <View style={styles.buttonRow}>
              {buttons.map((label, index) => {
                const tone = buttonTone(label);
                return (
                  <Pressable
                    key={`${index}-${label}`}
                    accessibilityRole="button"
                    onPress={() => onPressButton(label, index)}
                    style={({ pressed }) => [
                      styles.btn,
                      tone === 'primary' && styles.btnPrimary,
                      tone === 'danger' && styles.btnDanger,
                      tone === 'neutral' && styles.btnNeutral,
                      tone === 'outline' && styles.btnOutline,
                      pressed && styles.btnPressed,
                    ]}
                  >
                    <Text
                      style={[
                        styles.btnText,
                        (tone === 'primary' || tone === 'danger') && styles.btnTextLight,
                        tone === 'neutral' && styles.btnTextNeutral,
                        tone === 'outline' && styles.btnTextOutline,
                      ]}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
              {showCancel ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={onCancel}
                  style={({ pressed }) => [styles.btn, styles.btnCancel, pressed && styles.btnPressed]}
                >
                  <Text style={styles.btnTextCancel}>{cancelLabel}</Text>
                </Pressable>
              ) : null}
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'flex-end',
    paddingHorizontal: 10,
    paddingBottom: 14,
    zIndex: 999,
    elevation: 20,
  },
  sheet: {
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#c5d8eb',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 16,
  },
  sheetLandscape: {
    alignSelf: 'center',
    width: '90%',
    maxWidth: 720,
    paddingVertical: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerText: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: '#123c5a',
    flexShrink: 1,
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#546e7a',
  },
  collapseBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: '#eef4fa',
  },
  collapseBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#123c5a',
  },
  messageScroll: {
    maxHeight: 140,
  },
  messageScrollLandscape: {
    maxHeight: 80,
  },
  message: {
    fontSize: 14,
    lineHeight: 20,
    color: '#222',
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 2,
  },
  btn: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minWidth: 72,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary: {
    backgroundColor: '#1976d2',
  },
  btnDanger: {
    backgroundColor: '#d32f2f',
  },
  btnNeutral: {
    backgroundColor: '#eceff1',
    borderWidth: 1,
    borderColor: '#b0bec5',
  },
  btnOutline: {
    backgroundColor: '#ffffff',
    borderWidth: 1.5,
    borderColor: '#1976d2',
  },
  btnCancel: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#b0bec5',
  },
  btnPressed: {
    opacity: 0.75,
  },
  btnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  btnTextLight: {
    color: '#ffffff',
  },
  btnTextNeutral: {
    color: '#37474f',
  },
  btnTextOutline: {
    color: '#1976d2',
  },
  btnTextCancel: {
    color: '#546e7a',
    fontSize: 13,
    fontWeight: '600',
  },
});
