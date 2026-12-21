import React, { useEffect, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppButton as Button } from './AppButton';

// The one selection screen used everywhere: full screen, title (lowered by
// one line so the status bar clock does not hide it), search box, searchable
// chip-row list, optional extra action above the cancel button at the bottom.
// Items are plain strings, or {label, value} when the shown text differs
// from the picked value (e.g. master-image source id).
export type SelectionItem = string | { label: string; value: string };

export function SelectionPicker({ visible, title, items, onPick, onCancel, extraAction, selectedValue }: {
  visible: boolean;
  title: string;
  items: SelectionItem[];
  onPick: (value: string) => void;
  onCancel: () => void;
  /** e.g. 前処理追加 / ROI追加. Shown above the cancel button. */
  extraAction?: { title: string; onPress: () => void };
  selectedValue?: string;
}) {
  const [query, setQuery] = useState('');
  useEffect(() => { if (visible) setQuery(''); }, [visible, title]);
  const normalized = items.map((item) => (typeof item === 'string' ? { label: item, value: item } : item));
  const filtered = normalized.filter((item) => item.label.includes(query));
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <View style={styles.container}>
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
            <Pressable
              style={[styles.chip, item.value === selectedValue && styles.chipActive]}
              onPress={() => onPick(item.value)}
            >
              <Text>{item.label}</Text>
            </Pressable>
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
  chipActive: { backgroundColor: '#90caf9' },
  meta: { color: '#555', fontSize: 12 },
});
