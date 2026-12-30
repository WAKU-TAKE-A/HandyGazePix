import React, { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  checkExpressionSyntax,
  insertExpressionToken,
  outputsForBlock,
  type ExpressionBlockSource,
  type ExpressionInputMode,
} from '../core/expressionInput';
import { SelectionPicker, type SelectionItem } from './SelectionPicker';

export type { ExpressionBlockSource };

export interface ExpressionInputProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  multiline?: boolean;
  mode: ExpressionInputMode;
  blocks?: ExpressionBlockSource[];
  selfBlock?: ExpressionBlockSource;
  variableNames?: string[];
  allowEmpty?: boolean;
}

const FUNCTIONS: { label: string; insert: string }[] = [
  { label: 'abs(x) 絶対値', insert: 'abs()' },
  { label: 'min(a,b) 最小', insert: 'min()' },
  { label: 'max(a,b) 最大', insert: 'max()' },
  { label: 'round(x) 四捨五入', insert: 'round()' },
  { label: 'floor(x) 切り捨て', insert: 'floor()' },
  { label: 'ceil(x) 切り上げ', insert: 'ceil()' },
  { label: 'len(x) 要素数/文字数', insert: 'len()' },
  { label: 'mean(x) 平均', insert: 'mean()' },
  { label: 'sum(x) 合計', insert: 'sum()' },
  { label: 'any(x) いずれか真', insert: 'any()' },
  { label: 'all(x) すべて真', insert: 'all()' },
  { label: 'upper(s) 大文字', insert: 'upper()' },
  { label: 'lower(s) 小文字', insert: 'lower()' },
];

const BOOL_OPS = ['and', 'or', '=', '!=', '>=', '<=', '>', '<', '(', ')', 'OK', 'NG', 'true', 'false', '+', '-', '*', '/'];
const ARITH_OPS = ['=', '+', '-', '*', '/', '%', '(', ')', '"'];

export function ExpressionInput({
  value,
  onChange,
  placeholder,
  multiline = false,
  mode,
  blocks = [],
  selfBlock,
  variableNames = [],
  allowEmpty = false,
}: ExpressionInputProps) {
  const selRef = useRef<{ start: number; end: number }>({ start: value.length, end: value.length });
  const [picker, setPicker] = useState<null | 'block' | 'output' | 'var' | 'fn' | 'preset'>(null);
  const [pickedBlock, setPickedBlock] = useState<ExpressionBlockSource | null>(null);

  const insertAtCursor = (token: string) => {
    const next = insertExpressionToken(value, selRef.current.start, selRef.current.end, token);
    selRef.current = { start: next.caret, end: next.caret };
    onChange(next.value);
  };

  const check = useMemo(
    () => checkExpressionSyntax(value, mode, blocks, selfBlock, variableNames, allowEmpty),
    [value, mode, blocks, selfBlock, variableNames, allowEmpty],
  );

  const presetItems = useMemo<{ label: string; value: string }[]>(() => {
    if (mode === 'final') {
      const insp = blocks.filter((b) => b.kind === 'inspection' || b.kind === 'position-correction' || b.kind === 'logic' || b.kind === 'mask-op');
      const items: { label: string; value: string }[] = [];
      if (insp.length) {
        items.push({ label: `全検査OK（AND）: ${insp.map((b) => `${b.name}.ok`).join(' and ')}`, value: insp.map((b) => `${b.name}.ok`).join(' and ') });
        items.push({ label: `いずれかOK（OR）: ${insp.map((b) => `${b.name}.ok`).join(' or ')}`, value: insp.map((b) => `${b.name}.ok`).join(' or ') });
      }
      items.push({ label: '常にOK（true）', value: 'true' });
      return items;
    }
    if (mode === 'condition') {
      const last = blocks[blocks.length - 1];
      const items: { label: string; value: string }[] = [];
      if (last) {
        items.push({ label: `直前がOK: ${last.name}.ok`, value: `${last.name}.ok` });
        items.push({ label: `直前がNG: ${last.name}.ng`, value: `${last.name}.ng` });
      }
      items.push({ label: '常に真（true）', value: 'true' });
      items.push({ label: '常に偽（false）', value: 'false' });
      return items;
    }
    if (mode === 'unit-judgement') {
      const first = selfBlock ? outputsForBlock(selfBlock, false).find((o) => o.key !== 'RetRoi' && o.key !== 'rois') : undefined;
      const key = first?.key ?? 'count';
      return [
        { label: `下限以上: ${key} >= 1`, value: `${key} >= 1` },
        { label: `範囲内: ${key} >= 0 and ${key} <= 255`, value: `${key} >= 0 and ${key} <= 255` },
      ];
    }
    const v = variableNames[0] ?? 'job.count';
    return [
      { label: `カウントアップ: ${v} = ${v} + 1`, value: `${v} = ${v} + 1` },
      { label: `リセット: ${v} = 0`, value: `${v} = 0` },
    ];
  }, [mode, blocks, selfBlock, variableNames]);

  const ops = mode === 'arithmetic' ? ARITH_OPS : BOOL_OPS;

  const pickerTitle =
    picker === 'block' ? 'ブロックを選択'
      : picker === 'output' ? `${pickedBlock?.name ?? selfBlock?.name ?? ''}の出力を選択`
        : picker === 'var' ? '変数を選択'
          : picker === 'fn' ? '関数を選択'
            : '定型プリセットを選択';

  const pickerItems: SelectionItem[] =
    picker === 'block' ? blocks.map((b) => ({ label: b.name, value: b.name }))
      : picker === 'output'
        ? (pickedBlock ? outputsForBlock(pickedBlock, true) : selfBlock ? outputsForBlock(selfBlock, false) : []).map((o) => ({ label: o.label, value: o.key }))
        : picker === 'var' ? variableNames.map((n) => ({ label: n, value: n }))
          : picker === 'fn' ? FUNCTIONS.map((f) => ({ label: f.label, value: f.insert }))
            : presetItems;

  return (
    <View style={styles.container}>
      <TextInput
        style={[styles.input, multiline && styles.multiline]}
        multiline={multiline}
        value={value}
        placeholder={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={onChange}
        onSelectionChange={(e) => { selRef.current = e.nativeEvent.selection; }}
      />
      <View style={styles.btnRow}>
        <Pressable
          style={styles.helperBtn}
          onPress={() => {
            if (mode === 'unit-judgement') {
              setPickedBlock(null);
              setPicker('output');
            } else {
              setPicker('block');
            }
          }}
        >
          <Text style={styles.helperBtnText}>＋ 出力</Text>
        </Pressable>
        <Pressable style={styles.helperBtn} onPress={() => setPicker('var')}>
          <Text style={styles.helperBtnText}>＋ 変数</Text>
        </Pressable>
        <Pressable style={styles.helperBtn} onPress={() => setPicker('fn')}>
          <Text style={styles.helperBtnText}>＋ 関数</Text>
        </Pressable>
        <Pressable style={[styles.helperBtn, styles.presetBtn]} onPress={() => setPicker('preset')}>
          <Text style={styles.presetBtnText}>★ 定型</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.opRow}>
        {ops.map((op) => (
          <Pressable key={op} style={styles.opChip} onPress={() => insertAtCursor(op)}>
            <Text style={styles.opChipText}>{op}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {check ? (
        <Text style={check.ok ? styles.okText : styles.errText}>
          {check.ok ? `✓ ${check.message}` : `✗ ${check.message}`}
        </Text>
      ) : null}
      <SelectionPicker
        visible={picker !== null}
        title={pickerTitle}
        items={pickerItems}
        onPick={(val) => {
          if (picker === 'block') {
            const b = blocks.find((x) => x.name === val) ?? null;
            setPickedBlock(b);
            setPicker(b ? 'output' : null);
            return;
          }
          if (picker === 'output') {
            insertAtCursor(pickedBlock ? `${pickedBlock.name}.${val}` : val);
          } else if (picker === 'var' || picker === 'fn') {
            insertAtCursor(val);
          } else if (picker === 'preset') {
            onChange(val);
            selRef.current = { start: val.length, end: val.length };
          }
          setPickedBlock(null);
          setPicker(null);
        }}
        onCancel={() => {
          setPickedBlock(null);
          setPicker(null);
        }}
      />
    </View>
  );
}

export default ExpressionInput;

const styles = StyleSheet.create({
  container: { gap: 4 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  helperBtn: { backgroundColor: '#e3edf7', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 5 },
  helperBtnText: { color: '#123c5a', fontSize: 12, fontWeight: '600' },
  presetBtn: { backgroundColor: '#fff3e0', borderWidth: 1, borderColor: '#ffb74d' },
  presetBtnText: { color: '#e65100', fontSize: 12, fontWeight: '600' },
  opRow: { gap: 5, paddingVertical: 2 },
  opChip: { backgroundColor: '#f1f5f9', borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 6, paddingHorizontal: 9, paddingVertical: 4 },
  opChipText: { color: '#0f172a', fontSize: 12, fontWeight: '600' },
  okText: { color: '#2e7d32', fontSize: 11, fontWeight: '600' },
  errText: { color: '#c62828', fontSize: 11 },
});
