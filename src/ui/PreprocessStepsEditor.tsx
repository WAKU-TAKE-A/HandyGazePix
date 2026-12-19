import React, { useState } from 'react';
import { Button, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { PreprocessStep } from '../core/types';
import { PREPROCESS_TYPES } from '../core/unitCatalog';

// Shared editor for preprocess steps: used by job preprocess blocks and by
// system-level preprocess definitions. Steps can be reordered (up/down),
// collapsed, added and removed. Settings are GUI controls only.
export function PreprocessStepsEditor({ steps, onChange, label = '前処理ステップ' }: {
  steps: PreprocessStep[];
  onChange: (steps: PreprocessStep[]) => void;
  label?: string;
}) {
  const [openSteps, setOpenSteps] = useState<Set<number>>(new Set());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {steps.length ? <View style={styles.row}><Button title="全有効" onPress={() => onChange(steps.map((x) => ({ ...x, enabled: true })))} /><Button title="全無効" onPress={() => onChange(steps.map((x) => ({ ...x, enabled: false })))} /></View> : null}
      {steps.map((step, i) => {
        const def = PREPROCESS_TYPES.find((t) => t.type === step.type);
        const open = openSteps.has(i);
        return (
          <View key={step.id ?? i} style={styles.card}>
            <View style={styles.row}>
              <Pressable style={{ flex: 1 }} onPress={() => setOpenSteps((prev) => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; })}>
                <Text style={[styles.label, step.enabled === false && { color: '#999' }]}>{open ? '▼' : '▶'} {i + 1}. {def?.label ?? step.type}{step.enabled === false ? '（無効）' : ''}</Text>
              </Pressable>
              <Button title={step.enabled === false ? '有効' : '無効'} onPress={() => onChange(steps.map((x, j) => j === i ? { ...x, enabled: x.enabled === false } : x))} />
              <Button title="↑" disabled={i === 0} onPress={() => move(i, -1)} />
              <Button title="↓" disabled={i >= steps.length - 1} onPress={() => move(i, 1)} />
            </View>
            {open ? <>
              {(def?.params ?? []).map((pd) => (
                <View key={pd.key} style={styles.field}>
                  <Text style={styles.meta}>{pd.label}（{pd.key}）</Text>
                  {pd.type === 'enum' ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{(pd.options ?? []).map((o) => <Pressable key={o} style={[styles.chip, String(step.params?.[pd.key] ?? pd.default) === o && styles.chipActive]} onPress={() => onChange(steps.map((x, j) => j === i ? { ...x, params: { ...x.params, [pd.key]: o } } : x))}><Text>{o}</Text></Pressable>)}</View>
                  ) : (
                    <TextInput style={styles.input} keyboardType="numeric" defaultValue={String(step.params?.[pd.key] ?? pd.default ?? '')} onEndEditing={(e) => { const v = Number(e.nativeEvent.text); if (Number.isFinite(v)) onChange(steps.map((x, j) => j === i ? { ...x, params: { ...x.params, [pd.key]: v } } : x)); }} />
                  )}
                </View>
              ))}
              <Button title="このステップを削除" onPress={() => onChange(steps.filter((_, j) => j !== i))} />
            </> : null}
          </View>
        );
      })}
      <Button title="前処理ステップを追加" onPress={() => setPickerOpen(true)} />
      <Modal visible={pickerOpen} animationType="slide">
        <View style={{ flex: 1, padding: 16, gap: 12 }}>
          <Text style={styles.label}>前処理を選択</Text>
          <TextInput style={styles.input} placeholder="検索" value={pickerQuery} onChangeText={setPickerQuery} autoCapitalize="none" autoCorrect={false} />
          <FlatList
            data={PREPROCESS_TYPES.map((t) => t.label).filter((n) => n.includes(pickerQuery))}
            keyExtractor={(n) => n}
            renderItem={({ item }) => (
              <Pressable style={[styles.chip, { marginBottom: 8 }]} onPress={() => {
                const t = PREPROCESS_TYPES.find((x) => x.label === item);
                if (t) onChange([...steps, { id: `pre-${Date.now()}`, type: t.type, params: Object.fromEntries(t.params.filter((pd) => pd.default !== undefined).map((pd) => [pd.key, pd.default as string | number | boolean])) }]);
                setPickerOpen(false); setPickerQuery('');
              }}><Text>{item}</Text></Pressable>
            )}
          />
          <Button title="キャンセル" onPress={() => { setPickerOpen(false); setPickerQuery(''); }} />
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: 'white', borderRadius: 12, padding: 14, gap: 10, elevation: 2 },
  label: { fontWeight: '600', marginTop: 4 },
  meta: { color: '#555', fontSize: 12 },
  field: { gap: 4 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, marginRight: 8 },
  chipActive: { backgroundColor: '#90caf9' },
});
