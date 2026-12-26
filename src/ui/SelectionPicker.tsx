import React, { useEffect, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { AppButton as Button } from './AppButton';

// The one selection screen used everywhere: full screen, title (lowered by
// one line so the status bar clock does not hide it), search box, searchable
// chip-row list, optional extra action above the cancel button at the bottom.
// Items are plain strings, or {label, value} when the shown text differs
// from the picked value (e.g. master-image source id).
// Deletion (2026-12-24 user instruction): an item with deletable=true
// shows a ✕ mark at the right end of its row; tapping it asks for
// confirmation and calls onDelete(value). Referenced definitions must
// be passed with deletable unset/false so they show no mark at all.
export type SelectionItem = string | { label: string; value: string; deletable?: boolean };

export function SelectionPicker({ visible, title, items, onPick, onCancel, extraAction, selectedValue, onDelete, deleteNoun }: {
  visible: boolean;
  title: string;
  items: SelectionItem[];
  onPick: (value: string) => void;
  onCancel: () => void;
  /** Called after the user confirms deletion of a deletable item. */
  onDelete?: (value: string) => void;
  /** Noun used in the confirmation dialog, e.g. 'モデル'. */
  deleteNoun?: string;
  /** e.g. 前処理追加 / ROI追加. Shown above the cancel button. */
  extraAction?: { title: string; onPress: () => void };
  selectedValue?: string;
}) {
  const [query, setQuery] = useState('');
  // Landscape: the status-bar clearance paddingTop 48 wastes a large
  // share of the short screen height; shrink it (portrait unchanged).
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const landscape = windowWidth > windowHeight;
  useEffect(() => { if (visible) setQuery(''); }, [visible, title]);
  const normalized = items.map((item) => (typeof item === 'string' ? { label: item, value: item } : item));
  const filtered = normalized.filter((item) => item.label.includes(query));
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel} supportedOrientations={['portrait', 'landscape']}>
      <View style={[styles.container, landscape && { paddingTop: 12 }]}>
        <Text style={styles.title}>{title}</Text>
        <TextInput
          style={styles.input}
          placeholder="検索"
          value={query}
          onChangeText={setQuery}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <FlatList
          data={filtered}
          keyExtractor={(item, index) => `${item.value}:${index}`}
          renderItem={({ item }) => (
            <View style={[styles.chip, styles.row, item.value === selectedValue && styles.chipActive]}>
              <Pressable style={styles.rowMain} onPress={() => onPick(item.value)}>
                <Text>{item.label}</Text>
              </Pressable>
              {item.deletable && onDelete ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${item.label}を削除`}
                  style={styles.deleteMark}
                  onPress={() => {
                    Alert.alert(
                      `${deleteNoun ?? '項目'}の削除`,
                      `「${item.label}」を削除しますか？`,
                      [
                        { text: 'キャンセル', style: 'cancel' },
                        { text: '削除', style: 'destructive', onPress: () => onDelete(item.value) },
                      ],
                    );
                  }}
                >
                  <Text style={styles.deleteMarkText}>✕</Text>
                </Pressable>
              ) : null}
            </View>
          )}
          ListEmptyComponent={<Text style={styles.meta}>{normalized.length === 0 ? '選択できるものがありません' : '検索に一致するものがありません'}</Text>}
        />
        {extraAction ? <Button title={extraAction.title} onPress={extraAction.onPress} /> : null}
        <Button title="キャンセル" onPress={onCancel} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // paddingTop 48 = usual 16 + one line, so the title clears the status bar.
  container: { flex: 1, padding: 16, paddingTop: 48, gap: 12, backgroundColor: 'white' },
  title: { fontSize: 16, fontWeight: '700' },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 14, marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowMain: { flex: 1 },
  // Delete mark: red background, white text (danger colour rule).
  deleteMark: { backgroundColor: '#d32f2f', borderRadius: 12, width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  deleteMarkText: { color: '#ffffff', fontSize: 16, fontWeight: '700', lineHeight: 18 },
  chipActive: { backgroundColor: '#90caf9' },
  meta: { color: '#555', fontSize: 12 },
});
