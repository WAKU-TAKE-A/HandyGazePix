import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppButton as Button } from './AppButton';
import type { StateGuidanceInfo, StateGuidanceResult } from '../core/engine';

// Work-support guidance screen: the current state (= current step)
// and its instruction in large type, elapsed time in the state, and
// big buttons for manual transition (next / back / end) plus a state
// jump list. Button colours follow the app rule: primary action =
// blue background white text, cancel-like = white background blue
// text blue border (AppButton variants).
export function StateGuidanceSheet({ info, landscape, onAction }: {
  info: StateGuidanceInfo;
  landscape?: boolean;
  onAction: (result: StateGuidanceResult) => void;
}) {
  const [elapsedMs, setElapsedMs] = useState(info.elapsedMs);
  useEffect(() => {
    const base = Date.now() - info.elapsedMs;
    setElapsedMs(info.elapsedMs);
    const timer = setInterval(() => setElapsedMs(Date.now() - base), 250);
    return () => clearInterval(timer);
  }, [info]);
  const seconds = Math.floor(elapsedMs / 1000);
  const elapsedText = seconds >= 60
    ? `${Math.floor(seconds / 60)}分${String(seconds % 60).padStart(2, '0')}秒`
    : `${seconds}秒`;
  return (
    <View style={[styles.sheet, landscape && styles.sheetLandscape]}>
      <Text style={styles.blockName}>{info.blockName}</Text>
      <Text style={styles.state}>{info.state}</Text>
      {info.guidance ? <Text style={styles.guidance}>{info.guidance}</Text> : null}
      <Text style={styles.elapsed}>この工程の経過時間: {elapsedText}</Text>
      <View style={styles.buttonRow}>
        <Button title="次へ" variant="primary" style={styles.bigButton} textStyle={styles.bigButtonText} onPress={() => onAction({ action: 'next' })} />
        <Button title="戻る" variant="cancel" style={styles.bigButton} textStyle={styles.bigButtonText} onPress={() => onAction({ action: 'back' })} />
        <Button title="終了" variant="cancel" style={styles.bigButton} textStyle={styles.bigButtonText} onPress={() => onAction({ action: 'end' })} />
      </View>
      {info.states.length > 1 && (
        <>
          <Text style={styles.jumpLabel}>状態へジャンプ</Text>
          <View style={styles.jumpRow}>
            {info.states.map((state) => (
              <Pressable
                key={state}
                style={[styles.jumpChip, state === info.state && styles.jumpChipCurrent]}
                onPress={() => onAction({ action: 'goto', next: state })}
              >
                <Text style={[styles.jumpChipText, state === info.state && styles.jumpChipTextCurrent]}>{state}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: 'white', borderTopWidth: 3, borderTopColor: '#6a1b9a',
    padding: 20, paddingBottom: 28, gap: 10, elevation: 8,
  },
  sheetLandscape: { paddingVertical: 12 },
  blockName: { color: '#555', fontSize: 14, fontWeight: '600' },
  state: { fontSize: 40, fontWeight: '800', color: '#4a148c' },
  guidance: { fontSize: 24, lineHeight: 34, fontWeight: '600' },
  elapsed: { color: '#555', fontSize: 16 },
  buttonRow: { flexDirection: 'row', gap: 10, marginTop: 6 },
  bigButton: { flex: 1, minHeight: 64 },
  bigButtonText: { fontSize: 22 },
  jumpLabel: { color: '#555', fontSize: 13, fontWeight: '600', marginTop: 4 },
  jumpRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  jumpChip: { backgroundColor: '#ede7f6', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 9 },
  jumpChipCurrent: { backgroundColor: '#6a1b9a' },
  jumpChipText: { color: '#4a148c', fontWeight: '700', fontSize: 15 },
  jumpChipTextCurrent: { color: '#ffffff' },
});
