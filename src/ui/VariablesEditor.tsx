import React from 'react';
import { Alert, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { AppButton as Button } from './AppButton';
import type { Scalar, VariableDef } from '../core/types';

// Variable definitions, edited where they belong: system variables in
// the settings tab, job variables in the job tab. The JSON form is the
// same VariableDef the engine reads (scope.name, initial, persist).
// Rename/delete go through the caller so expression references in jobs
// can follow the rename and referenced variables cannot be deleted.
const TYPE_LABELS: Record<VariableDef['type'], string> = {
  number: '数値',
  string: '文字列',
  boolean: '真偽値',
  datetime: '日時',
};

function initialText(v: VariableDef): string {
  const first = v.initial[0];
  return first === undefined ? '' : String(first);
}

function parseInitial(type: VariableDef['type'], text: string): Scalar[] | null {
  if (type === 'number') {
    const n = Number(text);
    return text.trim() !== '' && Number.isFinite(n) ? [n] : null;
  }
  if (type === 'boolean') return [text === 'true'];
  return [text];
}

export function VariablesEditor({ title, note, scope, variables, currentValues, onChange, onRename, onDelete, onResetValue, makeId }: {
  title: string;
  note: string;
  scope: 'system' | 'job';
  variables: VariableDef[];
  /** scope.name -> current value (persistent cache / last run). */
  currentValues?: Record<string, unknown>;
  onChange: (variables: VariableDef[]) => void;
  onRename: (oldName: string, newName: string) => void;
  onDelete: (variable: VariableDef) => void;
  onResetValue?: (variable: VariableDef) => void;
  makeId: () => string;
}) {
  const patch = (id: string, p: Partial<VariableDef>) =>
    onChange(variables.map((v) => (v.id === id ? { ...v, ...p } : v)));
  const add = () => {
    let n = 1;
    while (variables.some((v) => v.name === `変数${String(n).padStart(3, '0')}`)) n++;
    onChange([...variables, {
      id: makeId(),
      name: `変数${String(n).padStart(3, '0')}`,
      scope,
      type: 'number',
      initial: [0],
      persist: scope === 'system' ? true : undefined,
    }]);
  };
  return (
    <View style={{ gap: 10 }}>
      <Text style={styles.section}>{title}</Text>
      <Text style={styles.meta}>{note}</Text>
      {variables.map((v) => {
        const key = `${v.scope}.${v.name}`;
        const current = currentValues && key in currentValues ? currentValues[key] : undefined;
        const duplicate = variables.filter((x) => x.name === v.name).length > 1;
        return (
          <View key={v.id} style={styles.card}>
            <View style={styles.row}>
              <Text style={[styles.cardTitle, { flex: 1 }]}>{key}</Text>
              <Button
                title="✕"
                onPress={() => Alert.alert('変数削除', `「${key}」を削除しますか？`, [
                  { text: 'キャンセル', style: 'cancel' },
                  { text: '削除', style: 'destructive', onPress: () => onDelete(v) },
                ])}
              />
            </View>
            {duplicate ? <Text style={styles.error}>名前が重複しています</Text> : null}
            <Text style={styles.label}>名前</Text>
            <TextInput
              style={styles.input}
              defaultValue={v.name}
              autoCapitalize="none"
              autoCorrect={false}
              onEndEditing={(e) => {
                const name = e.nativeEvent.text.trim();
                if (name && name !== v.name) onRename(v.name, name);
              }}
            />
            <Text style={styles.label}>型</Text>
            <View style={styles.chipRow}>
              {(Object.keys(TYPE_LABELS) as VariableDef['type'][]).map((t) => (
                <Pressable
                  key={t}
                  style={[styles.chip, v.type === t && styles.chipActive]}
                  onPress={() => {
                    if (t === v.type) return;
                    const initial = t === 'number' ? [0] : t === 'boolean' ? [false] : [''];
                    patch(v.id, { type: t, initial });
                  }}
                >
                  <Text>{TYPE_LABELS[t]}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.label}>初期値</Text>
            {v.type === 'boolean' ? (
              <View style={styles.chipRow}>
                {([true, false] as const).map((b) => (
                  <Pressable
                    key={String(b)}
                    style={[styles.chip, (v.initial[0] === true) === b && styles.chipActive]}
                    onPress={() => patch(v.id, { initial: [b] })}
                  >
                    <Text>{b ? 'true' : 'false'}</Text>
                  </Pressable>
                ))}
              </View>
            ) : (
              <TextInput
                key={`${v.id}-${v.type}-${initialText(v)}`}
                style={styles.input}
                defaultValue={initialText(v)}
                keyboardType={v.type === 'number' ? 'numeric' : 'default'}
                autoCapitalize="none"
                autoCorrect={false}
                onEndEditing={(e) => {
                  const initial = parseInitial(v.type, e.nativeEvent.text);
                  if (initial) patch(v.id, { initial });
                }}
              />
            )}
            <View style={styles.row}>
              <Text style={{ flex: 1 }}>永続化（アプリ再起動後も値を保持）</Text>
              <Switch value={Boolean(v.persist)} onValueChange={(persist) => patch(v.id, { persist })} />
            </View>
            <Text style={styles.meta}>
              現在値: {current === undefined ? '（未実行・初期値から開始）' : JSON.stringify(current)}
            </Text>
            {v.persist && onResetValue ? (
              <Button title="現在値を初期値に戻す" onPress={() => onResetValue(v)} />
            ) : null}
          </View>
        );
      })}
      <Button title="変数を追加" onPress={add} />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: 18, fontWeight: '700', marginTop: 8 },
  card: { backgroundColor: 'white', borderRadius: 12, padding: 14, gap: 10, elevation: 2 },
  cardTitle: { fontSize: 17, fontWeight: '700' },
  label: { fontWeight: '600', marginTop: 4 },
  meta: { color: '#555', fontSize: 12 },
  error: { color: '#c62828', fontSize: 12 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 },
  chipActive: { backgroundColor: '#90caf9' },
});
