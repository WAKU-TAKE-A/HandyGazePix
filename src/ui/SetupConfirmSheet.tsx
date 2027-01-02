import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SetupConfirmOutcome } from '../core/setupConfirm';

export interface SetupConfirmSheetProps {
  visible: boolean;
  title: string;
  message: string;
  operators: string[];
  checks: string[];
  landscape?: boolean;
  onDone: (outcome: SetupConfirmOutcome) => void;
}

/**
 * Non-blocking bottom sheet for the setup-confirm block: operator
 * chips plus a checklist. The confirm button stays disabled until
 * an operator is selected (when candidates are given) and every
 * check item is ticked, so an unfinished setup cannot be waved
 * through. Colours follow the app rule: primary = blue background
 * white text, cancel-like = white background blue text blue border.
 */
export function SetupConfirmSheet({ visible, title, message, operators, checks, landscape = false, onDone }: SetupConfirmSheetProps) {
  const [operator, setOperator] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (visible) { setOperator(''); setChecked(new Set()); }
  }, [visible, title, message]);

  if (!visible) return null;

  const allChecked = checks.every((c) => checked.has(c));
  const canConfirm = allChecked && (operators.length === 0 || operator !== '');

  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <View style={[styles.sheet, landscape && styles.sheetLandscape]}>
        <Text style={styles.title}>{title}</Text>
        {message ? <Text style={styles.message}>{message}</Text> : null}
        <ScrollView style={[styles.body, landscape && styles.bodyLandscape]}>
          {operators.length > 0 && (
            <>
              <Text style={styles.label}>作業者</Text>
              <View style={styles.chipRow}>
                {operators.map((name) => (
                  <Pressable
                    key={name}
                    accessibilityRole="button"
                    onPress={() => setOperator(name)}
                    style={[styles.chip, operator === name && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, operator === name && styles.chipTextActive]}>{name}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
          {checks.length > 0 && <Text style={styles.label}>確認項目</Text>}
          {checks.map((item) => {
            const on = checked.has(item);
            return (
              <Pressable
                key={item}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                onPress={() => setChecked((prev) => {
                  const next = new Set(prev);
                  if (next.has(item)) next.delete(item); else next.add(item);
                  return next;
                })}
                style={styles.checkRow}
              >
                <Text style={styles.checkMark}>{on ? '☑' : '☐'}</Text>
                <Text style={styles.checkText}>{item}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <View style={styles.buttonRow}>
          <Pressable
            accessibilityRole="button"
            disabled={!canConfirm}
            onPress={() => onDone({ action: 'confirmed', operator, checked: checks.filter((c) => checked.has(c)) })}
            style={[styles.btn, styles.btnPrimary, !canConfirm && styles.btnDisabled]}
          >
            <Text style={styles.btnTextLight}>確認完了</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => onDone({ action: 'cancelled', operator, checked: checks.filter((c) => checked.has(c)) })}
            style={[styles.btn, styles.btnCancel]}
          >
            <Text style={styles.btnTextCancel}>途中終了</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', paddingHorizontal: 10, paddingBottom: 14, zIndex: 999, elevation: 20 },
  sheet: { backgroundColor: 'rgba(255,255,255,0.97)', borderRadius: 16, borderWidth: 1, borderColor: '#c5d8eb', paddingHorizontal: 14, paddingVertical: 12, gap: 8, shadowColor: '#000', shadowOffset: { width: 0, height: -2 }, shadowOpacity: 0.18, shadowRadius: 8, elevation: 16 },
  sheetLandscape: { alignSelf: 'center', width: '90%', maxWidth: 720, paddingVertical: 10 },
  title: { fontSize: 16, fontWeight: '700', color: '#123c5a' },
  message: { fontSize: 14, lineHeight: 20, color: '#222' },
  body: { maxHeight: 320 },
  bodyLandscape: { maxHeight: 200 },
  label: { fontWeight: '600', marginTop: 6, color: '#123c5a' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 4 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 9 },
  chipActive: { backgroundColor: '#1976d2' },
  chipText: { fontSize: 15, fontWeight: '600', color: '#123c5a' },
  chipTextActive: { color: '#ffffff' },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  checkMark: { fontSize: 22, color: '#1976d2' },
  checkText: { fontSize: 16, color: '#222', flexShrink: 1 },
  buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 2 },
  btn: { borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, minWidth: 96, alignItems: 'center', justifyContent: 'center' },
  btnPrimary: { backgroundColor: '#1976d2' },
  btnDisabled: { opacity: 0.35 },
  btnCancel: { backgroundColor: '#ffffff', borderWidth: 1.5, borderColor: '#1976d2' },
  btnTextLight: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  btnTextCancel: { color: '#1976d2', fontSize: 14, fontWeight: '700' },
});
