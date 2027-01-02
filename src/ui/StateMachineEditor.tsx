import React, { useState, type ReactNode } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { AppButton as Button } from './AppButton';
import { uid } from '../core/defaults';
import type { FlowCase, FlowUnit } from '../core/types';
import { ExpressionInput, type ExpressionBlockSource } from './ExpressionInput';
import { SelectionPicker } from './SelectionPicker';
import { stateMachineMermaid } from '../core/stateDiagram';

// State list editor for state-machine blocks, mirroring the switch
// case editor in App: state tabs on top, the selected state's
// settings below, then its unit list (rendered by App so block
// insertion / nesting behaves exactly like switch cases). Renaming a
// state rewrites every reference to it (transitions, timeoutNext,
// errorNext, params.initialState) in the same edit.
export function StateMachineEditor({ unit, onChange, priorBlocks, variableNames, jobNames, renderUnits }: {
  unit: FlowUnit;
  onChange: (unit: FlowUnit) => void;
  priorBlocks: ExpressionBlockSource[];
  variableNames: string[];
  jobNames: string[];
  renderUnits: (units: FlowUnit[], caseId: string) => ReactNode;
}) {
  const cases = unit.cases ?? [];
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = cases.find((c) => c.id === activeId) ?? cases[0];
  const [picker, setPicker] = useState<null | { title: string; items: { label: string; value: string }[]; selected?: string; onPick: (value: string) => void }>(null);
  const [timeoutDraft, setTimeoutDraft] = useState<string | null>(null);
  const [showDiagram, setShowDiagram] = useState(false);

  const setCases = (next: FlowCase[], params?: Record<string, unknown>) =>
    onChange({ ...unit, cases: next, ...(params ? { params: { ...(unit.params ?? {}), ...params } } : {}) });
  const patchActive = (patch: Partial<FlowCase>) => {
    if (!active) return;
    setCases(cases.map((c) => (c.id === active.id ? { ...c, ...patch } : c)));
  };
  const renameActive = (label: string) => {
    if (!active) return;
    const old = active.label;
    if (label === old) return;
    const follow = (name?: string) => (old !== '' && name === old ? label : name);
    const next = cases.map((c) => ({
      ...c,
      label: c.id === active.id ? label : c.label,
      timeoutNext: follow(c.timeoutNext),
      errorNext: follow(c.errorNext),
      transitions: c.transitions?.map((t) => ({ ...t, next: follow(t.next) ?? t.next })),
    }));
    const initialState = unit.params?.initialState;
    setCases(next, typeof initialState === 'string' && initialState === old ? { initialState: label } : undefined);
  };
  const moveActive = (dir: -1 | 1) => {
    if (!active) return;
    const i = cases.findIndex((c) => c.id === active.id);
    const j = i + dir;
    if (j < 0 || j >= cases.length) return;
    const next = [...cases];
    [next[i], next[j]] = [next[j], next[i]];
    setCases(next);
  };
  const statePicker = (title: string, selected: string | undefined, onPick: (value: string) => void, allowClear = false) =>
    setPicker({
      title,
      items: [
        ...(allowClear ? [{ label: '未設定', value: '' }] : []),
        ...cases.map((c) => ({ label: c.label, value: c.label })),
      ],
      selected,
      onPick,
    });

  return (
    <View style={styles.frame}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabRow}>
        {cases.map((c) => {
          const isActive = active?.id === c.id;
          return (
            <Pressable key={c.id} style={[styles.chip, isActive && styles.chipActive]} onPress={() => { setActiveId(c.id); setTimeoutDraft(null); }}>
              <Text style={[styles.chipText, isActive && styles.chipTextActive]}>
                {c.label || '（無名）'}{c.terminal ? ' ■終了' : ''}{c.jobName?.trim() ? ' ▶' : ` (${(c.units ?? []).length})`}
              </Text>
            </Pressable>
          );
        })}
        <Pressable
          style={styles.addChip}
          onPress={() => {
            let n = 1;
            while (cases.some((c) => c.label === `状態${n}`)) n++;
            const made: FlowCase = { id: uid('case'), label: `状態${n}`, guidance: '', transitions: [], units: [] };
            setCases([...cases, made]);
            setActiveId(made.id);
          }}
        >
          <Text style={styles.addChipText}>＋ 状態</Text>
        </Pressable>
      </ScrollView>
      <View style={styles.row}>
        <Button title={showDiagram ? '図を閉じる' : '図（Mermaid）'} onPress={() => setShowDiagram((v) => !v)} />
      </View>
      {showDiagram && (
        <ScrollView horizontal style={styles.diagramBox}>
          <Text selectable style={styles.diagramText}>{stateMachineMermaid(unit)}</Text>
        </ScrollView>
      )}
      {active && (
        <View style={styles.body}>
          <View style={styles.row}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              placeholder="状態名"
              value={active.label}
              onChangeText={renameActive}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Button title="↑" disabled={cases.findIndex((c) => c.id === active.id) === 0} onPress={() => moveActive(-1)} />
            <Button title="↓" disabled={cases.findIndex((c) => c.id === active.id) >= cases.length - 1} onPress={() => moveActive(1)} />
            {cases.length > 1 && (
              <Button
                title="✕"
                onPress={() => Alert.alert('状態削除', `状態「${active.label}」を削除しますか？（この状態への遷移は検証エラーとして残ります）`, [
                  { text: 'キャンセル', style: 'cancel' },
                  {
                    text: '削除', style: 'destructive',
                    onPress: () => {
                      const remaining = cases.filter((c) => c.id !== active.id);
                      setCases(remaining);
                      setActiveId(remaining[0]?.id ?? null);
                    },
                  },
                ])}
              />
            )}
          </View>
          <Text style={styles.meta}>手順提示文（guidance。手順提示画面に大きく表示）</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            multiline
            placeholder="例: 部品Aを治具にセットしてください"
            value={active.guidance ?? ''}
            onChangeText={(guidance) => patchActive({ guidance })}
          />
          <View style={styles.row}>
            <Text style={{ flex: 1 }}>終了状態（terminal。入ったら処理実行後にOK終了）</Text>
            <Switch value={Boolean(active.terminal)} onValueChange={(terminal) => patchActive({ terminal })} />
          </View>
          {!active.terminal && (
            <>
              <Text style={styles.section}>遷移（上から評価、条件が空なら無条件）</Text>
              {(active.transitions ?? []).map((t, ti) => (
                <View key={ti} style={styles.transitionRow}>
                  <ExpressionInput
                    mode="condition"
                    allowEmpty
                    placeholder="遷移条件式（空欄=無条件）"
                    value={t.condition ?? ''}
                    blocks={[...priorBlocks, ...(active.units ?? [])]}
                    variableNames={variableNames}
                    onChange={(text) => patchActive({
                      transitions: (active.transitions ?? []).map((x, i) => (i === ti ? { ...x, condition: text.trim() ? text : undefined } : x)),
                    })}
                  />
                  <View style={styles.row}>
                    <Text style={{ flex: 1 }}>遷移先: {t.next}</Text>
                    <Button title="遷移先を選択" onPress={() => statePicker('遷移先の状態を選択', t.next, (value) => patchActive({
                      transitions: (active.transitions ?? []).map((x, i) => (i === ti ? { ...x, next: value } : x)),
                    }))} />
                    <Button title="✕" onPress={() => patchActive({ transitions: (active.transitions ?? []).filter((_, i) => i !== ti) })} />
                  </View>
                </View>
              ))}
              <Button
                title="遷移を追加"
                onPress={() => patchActive({
                  transitions: [...(active.transitions ?? []), { next: cases.find((c) => c.id !== active.id)?.label ?? active.label }],
                })}
              />
              <Text style={styles.meta}>状態タイムアウト（秒、空欄で無効）</Text>
              <TextInput
                style={styles.input}
                keyboardType="numeric"
                placeholder="例: 30"
                value={timeoutDraft ?? (active.timeoutSeconds === undefined ? '' : String(active.timeoutSeconds))}
                onChangeText={(text) => {
                  setTimeoutDraft(text);
                  if (text.trim() === '') { patchActive({ timeoutSeconds: undefined }); return; }
                  const v = Number(text);
                  if (Number.isFinite(v) && v >= 0) patchActive({ timeoutSeconds: v });
                }}
              />
              {timeoutDraft !== null && timeoutDraft.trim() !== '' && !(Number.isFinite(Number(timeoutDraft)) && Number(timeoutDraft) >= 0)
                ? <Text style={styles.error}>0以上の数値を入力してください</Text> : null}
              <View style={styles.row}>
                <Text style={{ flex: 1 }}>タイムアウト遷移先: {active.timeoutNext ?? '未設定（超過でNG）'}</Text>
                <Button title="選択" onPress={() => statePicker('タイムアウト遷移先を選択', active.timeoutNext, (value) => patchActive({ timeoutNext: value || undefined }), true)} />
              </View>
              <View style={styles.row}>
                <Text style={{ flex: 1 }}>エラー遷移先: {active.errorNext ?? '未設定（エラーでNG）'}</Text>
                <Button title="選択" onPress={() => statePicker('エラー遷移先を選択', active.errorNext, (value) => patchActive({ errorNext: value || undefined }), true)} />
              </View>
            </>
          )}
          <View style={styles.row}>
            <Text style={{ flex: 1 }}>{active.jobName?.trim() ? `実行ジョブ: ▶ ${active.jobName}` : '実行ジョブ: 未選択（下のブロックを実行）'}</Text>
            <Button
              title="ジョブ選択"
              onPress={() => setPicker({
                title: '状態実行ジョブを選択',
                items: [{ label: '未選択（下のブロックを実行）', value: '' }, ...jobNames.map((name) => ({ label: name, value: name }))],
                selected: active.jobName,
                onPick: (value) => patchActive({ jobName: value || undefined }),
              })}
            />
            {active.jobName?.trim() ? <Button title="解除" onPress={() => patchActive({ jobName: undefined })} /> : null}
          </View>
          {active.jobName?.trim()
            ? <View style={styles.nestedCard}><Text style={styles.cardTitle}>▶ {active.jobName}</Text><Text style={styles.meta}>このジョブを実行して遷移判定へ進みます</Text></View>
            : renderUnits(active.units ?? [], active.id)}
        </View>
      )}
      <View style={styles.mergeBar}><Text style={styles.mergeBarText}>── {unit.name} 終了（終了状態で合流） ──</Text></View>
      <SelectionPicker
        visible={picker !== null}
        title={picker?.title ?? ''}
        items={picker?.items ?? []}
        selectedValue={picker?.selected}
        onPick={(value) => { picker?.onPick(value); setPicker(null); }}
        onCancel={() => setPicker(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  diagramBox: { backgroundColor: '#f4f6f8', borderWidth: 1, borderColor: '#c5d8eb', borderRadius: 8, padding: 10, maxHeight: 320 },
  diagramText: { fontFamily: 'monospace', fontSize: 12, color: '#123c5a' },
  frame: { marginTop: 4, marginLeft: 8, borderLeftWidth: 3, borderLeftColor: '#6a1b9a', borderWidth: 1, borderColor: '#d7c4e8', borderRadius: 10, backgroundColor: '#faf7fd', overflow: 'hidden' },
  tabRow: { paddingHorizontal: 8, paddingTop: 8, paddingBottom: 4, gap: 6, alignItems: 'center' },
  chip: { backgroundColor: '#ede7f6', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
  chipActive: { backgroundColor: '#6a1b9a' },
  chipText: { color: '#4a148c', fontWeight: '600', fontSize: 13 },
  chipTextActive: { color: '#ffffff' },
  addChip: { borderWidth: 1, borderColor: '#6a1b9a', borderStyle: 'dashed', borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6 },
  addChipText: { color: '#6a1b9a', fontWeight: '600', fontSize: 13 },
  body: { paddingHorizontal: 10, paddingVertical: 6, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  multiline: { minHeight: 56, textAlignVertical: 'top' },
  meta: { color: '#555', fontSize: 12 },
  error: { color: '#c62828', fontSize: 12 },
  section: { fontSize: 15, fontWeight: '700', marginTop: 6 },
  transitionRow: { gap: 6, borderWidth: 1, borderColor: '#e0d4f0', borderRadius: 8, padding: 8, backgroundColor: 'white' },
  nestedCard: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#d7c4e8', borderRadius: 12, padding: 10, gap: 4 },
  cardTitle: { fontSize: 17, fontWeight: '700' },
  mergeBar: { backgroundColor: '#ede7f6', paddingVertical: 6, alignItems: 'center', borderTopWidth: 1, borderTopColor: '#d7c4e8' },
  mergeBarText: { color: '#4a148c', fontSize: 12, fontWeight: '600' },
});
