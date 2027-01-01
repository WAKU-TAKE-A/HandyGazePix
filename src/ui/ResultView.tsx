import React, { useEffect, useMemo, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { coalesceRuns, formatOutputsSummary } from '../core/overlay';
import { profileGraphsFromOutputs, type ProfileGraph } from '../core/profile';
import type { OverlayItem, RunResult, UnitResult } from '../core/types';
import { AppButton } from './AppButton';

// Result display for the run tab (and log redraw): the captured image
// with every block's overlay items drawn over it, plus a result sheet
// (overall judgement large, one row per block with its judgement and
// main outputs). Tapping a block row emphasises only that block's
// overlay; tapping again (or 全表示) shows everything. Overlay items
// are data (src/core/overlay.ts), so a saved log redraws the same way;
// old logs without overlay data simply show the text sheet.
//
// Rendering is absolutely positioned Views (no react-native-svg, same
// as RoiEditor). Region runs are coalesced and budgeted so thousands
// of blobs cannot create thousands of views.

const MAX_LABELS = 100;
const REGION_RECT_BUDGET = 600;

interface PlacedItem {
  unitName: string;
  item: OverlayItem;
}

export function OverlayCanvas({
  uri,
  frameWidth,
  frameHeight,
  placed,
  highlightUnit,
  maxHeight = 420,
}: {
  uri?: string;
  frameWidth: number;
  frameHeight: number;
  placed: PlacedItem[];
  highlightUnit?: string | null;
  maxHeight?: number;
}) {
  const [boxWidth, setBoxWidth] = useState(0);
  const scale = boxWidth > 0 && frameWidth > 0
    ? Math.min(boxWidth / frameWidth, maxHeight / Math.max(1, frameHeight))
    : 0;
  const dispW = Math.max(1, frameWidth * scale);
  const dispH = Math.max(1, frameHeight * scale);
  const offsetX = Math.max(0, (boxWidth - dispW) / 2);

  const views = useMemo(() => {
    if (!scale) return null;
    const out: React.ReactNode[] = [];
    let labelCount = 0;
    let regionBudget = REGION_RECT_BUDGET;
    const label = (key: string, x: number, y: number, text: string | undefined, color: string, dim: boolean) => {
      if (!text || labelCount >= MAX_LABELS) return;
      labelCount++;
      out.push(
        <View key={key} pointerEvents="none" style={{
          position: 'absolute', left: offsetX + x * scale, top: Math.max(0, y * scale - 16),
          backgroundColor: color, borderRadius: 3, paddingHorizontal: 4, paddingVertical: 1,
          opacity: dim ? 0.3 : 0.95, maxWidth: 220,
        }}>
          <Text numberOfLines={1} style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>{text}</Text>
        </View>,
      );
    };
    placed.forEach(({ unitName, item }, idx) => {
      const dim = highlightUnit != null && highlightUnit !== unitName;
      const color = item.color ?? '#00c853';
      const opacity = dim ? 0.25 : 1;
      const borderWidth = highlightUnit === unitName ? 3 : 2;
      const key = `${unitName}-${idx}`;
      switch (item.kind) {
        case 'rect':
          out.push(
            <View key={key} pointerEvents="none" style={{
              position: 'absolute',
              left: offsetX + item.x * scale, top: item.y * scale,
              width: Math.max(2, item.width * scale), height: Math.max(2, item.height * scale),
              borderWidth, borderColor: color, opacity,
              transform: item.angle ? [{ rotate: `${item.angle}deg` }] : undefined,
            }} />,
          );
          label(`${key}-label`, item.x, item.y, item.label, color, dim);
          break;
        case 'circle':
          out.push(
            <View key={key} pointerEvents="none" style={{
              position: 'absolute',
              left: offsetX + (item.x - item.radius) * scale, top: (item.y - item.radius) * scale,
              width: Math.max(4, item.radius * 2 * scale), height: Math.max(4, item.radius * 2 * scale),
              borderWidth, borderColor: color, borderRadius: 9999, opacity,
            }} />,
          );
          label(`${key}-label`, item.x - item.radius, item.y - item.radius, item.label, color, dim);
          break;
        case 'region': {
          const rects = coalesceRuns(item.runs, Math.max(0, regionBudget));
          regionBudget -= rects.length;
          rects.forEach((r, ri) => {
            out.push(
              <View key={`${key}-r${ri}`} pointerEvents="none" style={{
                position: 'absolute',
                left: offsetX + r.x * scale, top: r.y * scale,
                width: Math.max(1, r.width * scale), height: Math.max(1, r.height * scale),
                backgroundColor: color, opacity: dim ? 0.08 : 0.35,
              }} />,
            );
          });
          out.push(
            <View key={`${key}-box`} pointerEvents="none" style={{
              position: 'absolute',
              left: offsetX + item.x * scale, top: item.y * scale,
              width: Math.max(2, item.width * scale), height: Math.max(2, item.height * scale),
              borderWidth: 1, borderColor: color, opacity,
            }} />,
          );
          label(`${key}-label`, item.x, item.y, item.label, color, dim);
          break;
        }
        case 'point':
          out.push(
            <View key={key} pointerEvents="none" style={{
              position: 'absolute',
              left: offsetX + item.x * scale - 4, top: item.y * scale - 4,
              width: 8, height: 8, borderRadius: 4,
              backgroundColor: color, borderWidth: 1, borderColor: '#fff', opacity,
            }} />,
          );
          label(`${key}-label`, item.x + 6 / scale, item.y, item.label, color, dim);
          break;
        case 'line': {
          const dx = (item.x2 - item.x1) * scale;
          const dy = (item.y2 - item.y1) * scale;
          const len = Math.hypot(dx, dy);
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          out.push(
            <View key={key} pointerEvents="none" style={{
              position: 'absolute',
              left: offsetX + item.x1 * scale, top: item.y1 * scale - 1,
              width: Math.max(1, len), height: 2,
              backgroundColor: color, opacity,
              transform: [{ rotate: `${angle}deg` }],
              transformOrigin: '0% 50%',
            }} />,
          );
          label(`${key}-label`, item.x1, item.y1, item.label, color, dim);
          break;
        }
        case 'text':
          label(key, item.x, item.y + 16 / scale, item.text, color, dim);
          break;
      }
    });
    return out;
  }, [placed, highlightUnit, scale, offsetX]);

  return (
    <View
      style={{ height: scale ? dispH : maxHeight, backgroundColor: '#111', borderRadius: 16, overflow: 'hidden' }}
      onLayout={(e) => setBoxWidth(e.nativeEvent.layout.width)}
    >
      {uri && scale > 0 ? (
        <Image
          source={{ uri }}
          style={{ position: 'absolute', left: offsetX, top: 0, width: dispW, height: dispH }}
          resizeMode="stretch"
        />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <Text style={{ color: '#ccc' }}>
            {uri ? '画像を読み込み中…' : '撮像画像がありません（オーバーレイのみ表示）'}
          </Text>
        </View>
      )}
      {views}
    </View>
  );
}


/** Profile graph for a profile block row: value (0-255) against pos,
 * edge position as a vertical marker, peak/valley dots. Drawn with
 * absolutely positioned Views like the overlay (no react-native-svg,
 * no new native dependency). The series is decimated in
 * core/profile.ts (min/max per bucket), so thousands of points stay
 * a few hundred segment views; stored data keeps every point. */
function ProfileGraphView({ graph }: { graph: ProfileGraph }) {
  const [width, setWidth] = useState(0);
  const height = 110;
  const padL = 30;
  const padR = 8;
  const padT = 14;
  const padB = 16;
  const plotW = Math.max(1, width - padL - padR);
  const plotH = height - padT - padB;
  const xOf = (pos: number) => padL + (graph.posMax > graph.posMin
    ? ((pos - graph.posMin) / (graph.posMax - graph.posMin)) * plotW
    : plotW / 2);
  const yOf = (value: number) => padT + (1 - Math.max(0, Math.min(255, value)) / 255) * plotH;
  const segments = useMemo(() => {
    if (!width) return null;
    const out: React.ReactNode[] = [];
    const pts = graph.series;
    for (let i = 1; i < pts.length; i++) {
      const x1 = xOf(pts[i - 1].pos);
      const y1 = yOf(pts[i - 1].value);
      const x2 = xOf(pts[i].pos);
      const y2 = yOf(pts[i].value);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
      out.push(
        <View key={i} pointerEvents="none" style={{
          position: 'absolute', left: x1, top: y1 - 1,
          width: Math.max(1, len), height: 2,
          backgroundColor: '#1976d2',
          transform: [{ rotate: `${angle}deg` }],
          transformOrigin: '0% 50%',
        }} />,
      );
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, width]);
  const dot = (pt: { pos: number; value: number } | null, color: string, key: string) => (
    pt && width ? (
      <View key={key} pointerEvents="none" style={{
        position: 'absolute', left: xOf(pt.pos) - 4, top: yOf(pt.value) - 4,
        width: 8, height: 8, borderRadius: 4,
        backgroundColor: color, borderWidth: 1, borderColor: '#fff',
      }} />
    ) : null
  );
  return (
    <View
      style={{ height, backgroundColor: '#fafcfe', borderWidth: 1, borderColor: '#cfd8dc', borderRadius: 8 }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <Text style={{ position: 'absolute', left: 2, top: padT - 7, fontSize: 10, color: '#666' }}>255</Text>
      <Text style={{ position: 'absolute', left: 8, top: padT + plotH - 7, fontSize: 10, color: '#666' }}>0</Text>
      <Text style={{ position: 'absolute', left: padL, top: height - 14, fontSize: 10, color: '#666' }}>
        {graph.posMin}
      </Text>
      <Text style={{ position: 'absolute', right: padR, top: height - 14, fontSize: 10, color: '#666' }}>
        {graph.posMax}
      </Text>
      <Text style={{ position: 'absolute', left: padL, top: 1, fontSize: 10, color: '#666' }}>
        {graph.label ? `${graph.label} ` : ''}プロファイル（{graph.pointCount}点）
        {graph.peak ? ` ピーク${Math.round(graph.peak.value)}@${graph.peak.pos}` : ''}
        {graph.valley ? ` 谷${Math.round(graph.valley.value)}@${graph.valley.pos}` : ''}
      </Text>
      {width > 0 && graph.edgeFraction !== null && (
        <>
          <View pointerEvents="none" style={{
            position: 'absolute', left: padL + graph.edgeFraction * plotW - 1, top: padT,
            width: 2, height: plotH, backgroundColor: '#c62828',
          }} />
          <Text style={{
            position: 'absolute',
            left: Math.max(padL, Math.min(width - 70, padL + graph.edgeFraction * plotW + 3)),
            top: padT, fontSize: 10, color: '#c62828', fontWeight: '700',
          }}>
            edge={graph.edgePosition}
          </Text>
        </>
      )}
      {segments}
      {dot(graph.peak, '#ef6c00', 'peak')}
      {dot(graph.valley, '#6a1b9a', 'valley')}
    </View>
  );
}

function judgementColor(j: string): string {
  return j === 'OK' ? '#2e7d32' : j === 'BUSY' ? '#ef6c00' : '#c62828';
}

/** The frame to draw on: the highlighted block's frame when one is
 * selected, otherwise the last block that produced an overlay, else
 * the last captured frame. */
function displayFrame(run: RunResult, highlightUnit: string | null) {
  const units = run.units;
  if (highlightUnit) {
    // Last OK occurrence: a monitoring block runs many times, and
    // its valid frame is the successful poll, not the first one.
    for (let i = units.length - 1; i >= 0; i--) {
      const u = units[i];
      if (u.unitName === highlightUnit && u.overlayFrame && u.judgement === 'OK') return u.overlayFrame;
    }
    for (let i = units.length - 1; i >= 0; i--) {
      const u = units[i];
      if (u.unitName === highlightUnit && u.overlayFrame) return u.overlayFrame;
    }
  }
  for (let i = units.length - 1; i >= 0; i--) {
    if (units[i].overlay?.length && units[i].overlayFrame) return units[i].overlayFrame!;
  }
  for (let i = units.length - 1; i >= 0; i--) {
    if (units[i].overlayFrame) return units[i].overlayFrame!;
  }
  const frame = run.frames[run.frames.length - 1];
  return frame ? { uri: frame.uri, width: frame.width, height: frame.height } : undefined;
}

export function ResultView({
  run,
  onRecapture,
  compact = false,
  maxHeight,
  pageSize = 20,
}: {
  run: RunResult;
  onRecapture?: () => void;
  compact?: boolean;
  /** Result blocks shown at once (system.resultPageSize). */
  pageSize?: number;
  /** Overlay image height cap. The run tab passes a screen-height
   * based value in landscape so the result fits the short screen;
   * unset keeps the portrait defaults (420, compact 300). */
  maxHeight?: number;
}) {
  const [highlight, setHighlight] = useState<string | null>(null);
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(0);
  useEffect(() => {
    setOpenKeys(new Set());
    setHighlight(null);
    setPage(0);
  }, [run.runId]);
  const safePageSize = Math.max(1, Math.min(500, Math.floor(pageSize) || 20));
  const pageCount = Math.max(1, Math.ceil(run.units.length / safePageSize));
  const safePage = Math.min(page, pageCount - 1);
  const pageUnits = run.units.slice(safePage * safePageSize, (safePage + 1) * safePageSize);
  const allUnitKeys = useMemo(
    () => run.units.map((u, i) => `${u.unitId}-${i}`),
    [run.units],
  );
  const frame = displayFrame(run, highlight);
  const placed: PlacedItem[] = useMemo(() => {
    const out: PlacedItem[] = [];
    for (const u of run.units) {
      // Only items drawn on the displayed capture itself: overlay
      // coordinates belong to the frame the block ran on, so items
      // from other captures (other states, earlier polls) must not
      // pile onto the last image. Tap a block row to see its frame.
      if (frame && u.overlayFrame && u.overlayFrame.uri !== frame.uri) continue;
      if (frame && !u.overlayFrame) continue;
      for (const item of u.overlay ?? []) out.push({ unitName: u.unitName, item });
    }
    return out;
  }, [run, frame, highlight]);
  const totalMs = Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt));

  return (
    <View style={{ gap: 10 }}>
      <View style={{
        backgroundColor: judgementColor(run.judgement), borderRadius: 12,
        paddingVertical: compact ? 8 : 14, alignItems: 'center', gap: 2,
      }}>
        <Text style={{ color: '#fff', fontSize: compact ? 24 : 36, fontWeight: '800' }}>
          {run.judgement}
        </Text>
        <Text style={{ color: '#fff', fontSize: 13 }}>
          {run.jobName}{run.simulation ? '（シミュレーション）' : ''} / {run.startedAt.slice(5, 19)} / {totalMs}ms
        </Text>
      </View>
      {frame && frame.width > 0 ? (
        <OverlayCanvas
          uri={frame.uri}
          frameWidth={frame.width}
          frameHeight={frame.height}
          placed={placed}
          highlightUnit={highlight}
          maxHeight={maxHeight ?? (compact ? 300 : 420)}
        />
      ) : (
        <Text>撮像画像がないため、結果テキストのみ表示します</Text>
      )}
      {(() => {
        // Only valid frames: the last OK frame per block. Failed
        // monitoring polls stay in the log, not on this screen.
        const byUnit = new Map<string, { uri: string; unitName: string }>();
        for (const u of run.units) {
          if (u.overlayFrame?.uri && u.judgement === 'OK') {
            byUnit.set(u.unitName, { uri: u.overlayFrame.uri, unitName: u.unitName });
          }
        }
        const seenUri = new Set<string>();
        const frames = [...byUnit.values()].filter((f) => {
          if (seenUri.has(f.uri)) return false;
          seenUri.add(f.uri);
          return true;
        });
        if (frames.length < 2) return null;
        return (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {frames.map((f, i) => (
              <Pressable
                key={f.uri}
                style={[styles.smallChip, frame?.uri === f.uri && styles.smallChipActive]}
                onPress={() => setHighlight(f.unitName)}
              >
                <Text style={styles.smallChipText}>画像{i + 1}（{f.unitName}）</Text>
              </Pressable>
            ))}
          </View>
        );
      })()}
      {onRecapture && (
        <AppButton title="再撮像（プレビューに戻る）" variant="cancel" onPress={onRecapture} />
      )}
      {highlight && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1 }}>「{highlight}」のオーバーレイを強調中</Text>
          <AppButton title="全表示" variant="cancel" onPress={() => setHighlight(null)} />
        </View>
      )}
      {run.units.length > 0 && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, fontSize: 13, color: '#555', fontWeight: '600' }}>
            ブロック結果（{run.units.length}件）
          </Text>
          <Pressable
            style={styles.smallChip}
            onPress={() => setOpenKeys(new Set(allUnitKeys))}
          >
            <Text style={styles.smallChipText}>すべて開く</Text>
          </Pressable>
          <Pressable
            style={styles.smallChip}
            onPress={() => { setOpenKeys(new Set()); setHighlight(null); }}
          >
            <Text style={styles.smallChipText}>すべて閉じる</Text>
          </Pressable>
        </View>
      )}
      {pageCount > 1 && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Pressable style={styles.smallChip} disabled={safePage === 0} onPress={() => setPage(0)}>
            <Text style={styles.smallChipText}>最初</Text>
          </Pressable>
          <Pressable style={styles.smallChip} disabled={safePage === 0} onPress={() => setPage(safePage - 1)}>
            <Text style={styles.smallChipText}>←</Text>
          </Pressable>
          <Text style={{ flex: 1, textAlign: 'center', fontSize: 13, color: '#555' }}>
            {safePage + 1} / {pageCount}（{safePage * safePageSize + 1}〜{Math.min(run.units.length, (safePage + 1) * safePageSize)}件目）
          </Text>
          <Pressable style={styles.smallChip} disabled={safePage >= pageCount - 1} onPress={() => setPage(safePage + 1)}>
            <Text style={styles.smallChipText}>→</Text>
          </Pressable>
          <Pressable style={styles.smallChip} disabled={safePage >= pageCount - 1} onPress={() => setPage(pageCount - 1)}>
            <Text style={styles.smallChipText}>最後</Text>
          </Pressable>
        </View>
      )}
      {pageUnits.map((u: UnitResult, i: number) => {
        const key = `${u.unitId}-${i}`;
        const isOpen = openKeys.has(key);
        const lines = isOpen ? formatOutputsSummary(u.outputs) : [];
        const active = highlight === u.unitName;
        const toggle = () => {
          setOpenKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
          setHighlight(isOpen ? (active ? null : highlight) : u.unitName);
        };
        return (
          <Pressable
            key={key}
            onPress={toggle}
            style={[styles.row, active && styles.rowActive]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ flex: 1, fontSize: 16, fontWeight: '700' }}>
                {isOpen ? '▼' : '▶'} {u.unitName}
              </Text>
              <View style={{
                backgroundColor: judgementColor(u.judgement), borderRadius: 6,
                paddingHorizontal: 10, paddingVertical: 3,
              }}>
                <Text style={{ color: '#fff', fontWeight: '800' }}>{u.judgement}</Text>
              </View>
            </View>
            {!isOpen && u.error ? (
              <Text numberOfLines={1} style={{ color: '#c62828', fontSize: 12 }}>エラー: {u.error}</Text>
            ) : null}
            {isOpen && (
              <>
                {u.error ? <Text style={{ color: '#c62828' }}>エラー: {u.error}</Text> : null}
                {lines.map((line, li) => (
                  <Text key={li} style={{ color: '#333' }}>{line}</Text>
                ))}
                {profileGraphsFromOutputs(u.outputs as Record<string, unknown>).map((g, gi) => (
                  <ProfileGraphView key={`profile-${gi}`} graph={g} />
                ))}
                {u.overlayTruncated ? (
                  <Text style={{ color: '#ef6c00' }}>
                    オーバーレイは上限のため他{u.overlayTruncated}件を省略（数値は上記・ログ参照）
                  </Text>
                ) : null}
              </>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    backgroundColor: '#fff', borderRadius: 12, padding: 12, gap: 4, elevation: 2,
  },
  rowActive: { borderWidth: 2, borderColor: '#1976d2' },
  smallChip: {
    backgroundColor: '#e3edf7', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5,
  },
  smallChipActive: { backgroundColor: '#90caf9' },
  smallChipText: { fontSize: 12, color: '#123c5a', fontWeight: '600' },
});
