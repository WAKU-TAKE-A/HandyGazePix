import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native';
import type { Roi } from '../core/types';

// Finger-friendly ROI editor. Draw with a drag on empty space, tap an ROI to
// select it, drag inside to move, drag corner handles to resize, drag the
// round handle above a rotated rect to rotate. Coordinates are stored in
// image pixels; the canvas scales to the available width keeping aspect.
// Rendering uses absolutely positioned Views only (no react-native-svg).

export interface RoiEditorProps {
  rois: Roi[];
  onChange: (rois: Roi[]) => void;
  imageWidth?: number;
  imageHeight?: number;
  imageUri?: string;
  /** Restrict drawable shapes. Template range setting passes ['rect']:
   * same drawing operation as a system ROI, rectangle only. */
  allowedModes?: DrawMode[];
  title?: string;
  hint?: string;
  emptyText?: string;
  /** Hide the name / inside-outside fields (template range: the range
   * has no name and no mask mode; showing dead controls is forbidden). */
  hideIdentityFields?: boolean;
  initialSelectedId?: string;
  /** Fires while a finger gesture (draw/move/resize/rotate) is active so
   * parent ScrollViews can temporarily disable scrolling. */
  onDrawingChange?: (drawing: boolean) => void;
}

type DrawMode = 'select' | 'rect' | 'rotated-rect' | 'circle' | 'free' | 'line' | 'polyline';
type Point = { x: number; y: number };
type Corner = 'nw' | 'ne' | 'sw' | 'se';

const MODES: { mode: DrawMode; label: string; hint: string }[] = [
  { mode: 'select', label: '選択/移動', hint: '既存ROIをタップで選択・ドラッグで移動できます' },
  { mode: 'rect', label: '矩形', hint: 'ドラッグして矩形を描きます（既存ROIの上からも描けます）' },
  { mode: 'rotated-rect', label: '回転矩形', hint: 'ドラッグで矩形を作り、上の丸ハンドルで回転します' },
  { mode: 'circle', label: '円', hint: 'ドラッグして円（楕円）を描きます' },
  { mode: 'free', label: 'フリーハンド', hint: '指でなぞった形がそのまま領域になります（既存ROIの上からも描けます）' },
  { mode: 'line', label: '直線', hint: '始点から終点へドラッグします。太さは下で調整できます' },
  { mode: 'polyline', label: 'フリーライン', hint: '指でなぞった軌跡が閉じない線になります。太さは下で調整できます' },
];

const SHAPE_LABELS: Record<Roi['shape'], string> = {
  rect: '矩形',
  'rotated-rect': '回転矩形',
  circle: '円',
  polygon: '多角形',
  annulus: '円環',
  free: 'フリーハンド',
  line: '直線',
  polyline: 'フリーライン',
  region: 'region（ファイル参照）',
};

const MIN_SIZE = 4; // image px
const HANDLE_HIT_DISPLAY_PX = 26; // generous touch target, larger than the visual handle

function uid(): string {
  return `roi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
function rotatePoint(p: Point, center: Point, angleDeg: number): Point {
  const a = (angleDeg * Math.PI) / 180;
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return { x: center.x + dx * Math.cos(a) - dy * Math.sin(a), y: center.y + dx * Math.sin(a) + dy * Math.cos(a) };
}
function centerOf(roi: Roi): Point {
  return { x: roi.x + roi.width / 2, y: roi.y + roi.height / 2 };
}
function cornersOf(roi: Roi): Record<Corner, Point> {
  const raw: Record<Corner, Point> = {
    nw: { x: roi.x, y: roi.y },
    ne: { x: roi.x + roi.width, y: roi.y },
    sw: { x: roi.x, y: roi.y + roi.height },
    se: { x: roi.x + roi.width, y: roi.y + roi.height },
  };
  if (roi.shape === 'rotated-rect' && roi.angle) {
    const c = centerOf(roi);
    (Object.keys(raw) as Corner[]).forEach((k) => {
      raw[k] = rotatePoint(raw[k], c, roi.angle ?? 0);
    });
  }
  return raw;
}
function rotateHandlePos(roi: Roi, offsetImg: number): Point {
  const c = centerOf(roi);
  return rotatePoint({ x: c.x, y: roi.y - offsetImg }, c, roi.angle ?? 0);
}
function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist(p, a);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1);
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}
function pointInPolygon(p: Point, points: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
function hitRoi(roi: Roi, p: Point, toleranceImg: number): boolean {
  const c = centerOf(roi);
  switch (roi.shape) {
    case 'rect':
    case 'region': // file-referenced region: hit by bounding box
      return p.x >= roi.x - toleranceImg && p.x <= roi.x + roi.width + toleranceImg &&
        p.y >= roi.y - toleranceImg && p.y <= roi.y + roi.height + toleranceImg;
    case 'rotated-rect': {
      const local = rotatePoint(p, c, -(roi.angle ?? 0));
      return Math.abs(local.x - c.x) <= roi.width / 2 + toleranceImg &&
        Math.abs(local.y - c.y) <= roi.height / 2 + toleranceImg;
    }
    case 'circle':
    case 'annulus': {
      const rx = Math.max(1, roi.width / 2);
      const ry = Math.max(1, roi.height / 2);
      const d = Math.hypot((p.x - c.x) / rx, (p.y - c.y) / ry);
      if (roi.shape === 'circle') return d <= 1 + toleranceImg / Math.min(rx, ry);
      return d <= 1.15 && d >= (roi.innerRadius ?? 0.5) - 0.15;
    }
    case 'free':
    case 'polygon': {
      const pts = roi.points ?? [];
      if (pts.length < 3) return false;
      if (pointInPolygon(p, pts)) return true;
      return pts.some((pt, i) => distToSegment(p, pt, pts[(i + 1) % pts.length]) <= toleranceImg);
    }
    case 'line':
    case 'polyline': {
      const pts = roi.points ?? [];
      if (pts.length < 2) return false;
      const tol = Math.max((roi.lineWidth ?? 8) / 2, toleranceImg);
      return pts.some((pt, i) => i > 0 && distToSegment(p, pts[i - 1], pt) <= tol);
    }
    default:
      return false;
  }
}
function bboxOf(points: Point[]): { x: number; y: number; width: number; height: number } {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
function roundRoi(roi: Roi): Roi {
  const r = (v: number) => Math.round(v * 10) / 10;
  return {
    ...roi,
    x: r(roi.x), y: r(roi.y), width: r(roi.width), height: r(roi.height),
    angle: roi.angle !== undefined ? Math.round(roi.angle * 10) / 10 : undefined,
    points: roi.points?.map((p) => ({ x: r(p.x), y: r(p.y) })),
  };
}

type Gesture =
  | { type: 'draw'; start: Point }
  | { type: 'move'; roiId: string; start: Point; orig: Roi }
  | { type: 'resize'; roiId: string; corner: Corner; orig: Roi }
  | { type: 'rotate'; roiId: string; orig: Roi }
  | null;

function RepeatStepButton({ label, onTap, onRepeat }: { label: string; onTap: () => void; onRepeat: () => void }): React.JSX.Element {
  const onTapRef = useRef(onTap);
  const onRepeatRef = useRef(onRepeat);
  onTapRef.current = onTap;
  onRepeatRef.current = onRepeat;
  const delayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const repeatedRef = useRef(false);

  const stop = () => {
    if (delayRef.current) { clearTimeout(delayRef.current); delayRef.current = null; }
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
  };

  useEffect(() => stop, []);

  return (
    <Pressable
      style={styles.stepButton}
      onPressIn={() => {
        stop();
        repeatedRef.current = false;
        delayRef.current = setTimeout(() => {
          repeatedRef.current = true;
          onRepeatRef.current();
          intervalRef.current = setInterval(() => {
            onRepeatRef.current();
          }, 90);
        }, 350);
      }}
      onPressOut={stop}
      onPress={() => {
        if (repeatedRef.current) {
          repeatedRef.current = false;
          return;
        }
        onTapRef.current();
      }}
    >
      <Text style={styles.stepText}>{label}</Text>
    </Pressable>
  );
}

export function RoiEditor(props: RoiEditorProps): React.JSX.Element {
  const imageWidth = props.imageWidth ?? 320;
  const imageHeight = props.imageHeight ?? 240;
  const allowedModes = props.allowedModes ?? MODES.map((m) => m.mode);
  const [mode, setMode] = useState<DrawMode>(allowedModes[0] ?? 'select');
  const [selectedId, setSelectedId] = useState<string | null>(props.initialSelectedId ?? null);
  const [canvasWidth, setCanvasWidth] = useState(320);
  const [draft, setDraft] = useState<Roi | null>(null);
  const [lineWidth, setLineWidth] = useState(8);
  const [zoom, setZoom] = useState(1);
  const [drawing, setDrawing] = useState(false);

  const setActiveDrawing = (active: boolean) => {
    setDrawing(active);
    latest.current.props.onDrawingChange?.(active);
  };

  const scale = (canvasWidth / imageWidth) * zoom;
  const canvasHeight = imageHeight * scale;
  const selected = props.rois.find((r) => r.id === selectedId) ?? null;

  // Latest values for the once-created PanResponder.
  const latest = useRef({ props, mode, selectedId, scale, imageWidth, imageHeight, lineWidth });
  latest.current = { props, mode, selectedId, scale, imageWidth, imageHeight, lineWidth };
  const gesture = useRef<Gesture>(null);
  const draftRef = useRef<Roi | null>(null);

  const toImage = (e: GestureResponderEvent): Point => {
    const { scale: s, imageWidth: iw, imageHeight: ih } = latest.current;
    return {
      x: clamp(e.nativeEvent.locationX / s, 0, iw),
      y: clamp(e.nativeEvent.locationY / s, 0, ih),
    };
  };

  const updateRoi = (next: Roi) => {
    const { props: p } = latest.current;
    p.onChange(p.rois.map((r) => (r.id === next.id ? roundRoi(next) : r)));
  };

  const uniqueName = (shape: Roi['shape']): string => {
    const base = SHAPE_LABELS[shape];
    const names = new Set(latest.current.props.rois.map((r) => r.name));
    for (let i = 1; ; i++) {
      const candidate = `${base}${i}`;
      if (!names.has(candidate)) return candidate;
    }
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const { props: p, selectedId: selId, scale: s, mode: m, lineWidth: lw } = latest.current;
          const pt = toImage(e);
          const hitTol = HANDLE_HIT_DISPLAY_PX / s;
          const sel = p.rois.find((r) => r.id === selId) ?? null;
          // 1) Handles of the selected ROI win.
          if (sel && (sel.shape === 'rect' || sel.shape === 'circle' || sel.shape === 'rotated-rect')) {
            if (sel.shape === 'rotated-rect' && dist(pt, rotateHandlePos(sel, 28 / s)) <= hitTol) {
              gesture.current = { type: 'rotate', roiId: sel.id, orig: sel };
              setActiveDrawing(true);
              return;
            }
            const corners = cornersOf(sel);
            for (const corner of Object.keys(corners) as Corner[]) {
              if (dist(pt, corners[corner]) <= hitTol) {
                gesture.current = { type: 'resize', roiId: sel.id, corner, orig: sel };
                setActiveDrawing(true);
                return;
              }
            }
          }
          // 2) In 'select' mode (or single-mode editors like template range),
          // tap/drag inside an existing ROI selects and moves it.
          // In multi-mode draw tools (rect, free, ...), dragging anywhere
          // starts drawing a new ROI -- even on top of a full-frame ROI.
          const allowMove = m === 'select' || (p.allowedModes?.length === 1);
          if (allowMove) {
            for (let i = p.rois.length - 1; i >= 0; i--) {
              if (hitRoi(p.rois[i], pt, 10 / s)) {
                setSelectedId(p.rois[i].id);
                gesture.current = { type: 'move', roiId: p.rois[i].id, start: pt, orig: p.rois[i] };
                setActiveDrawing(true);
                return;
              }
            }
            if (m === 'select') {
              setSelectedId(null);
              return;
            }
          }
          // 3) Start drawing in the current mode.
          gesture.current = { type: 'draw', start: pt };
          setActiveDrawing(true);
          const base: Roi = {
            id: uid(),
            name: uniqueName(m),
            shape: m,
            x: pt.x, y: pt.y, width: 0, height: 0,
            angle: m === 'rotated-rect' ? 0 : undefined,
            points: m === 'free' || m === 'line' || m === 'polyline' ? [pt] : undefined,
            lineWidth: m === 'line' || m === 'polyline' ? lw : undefined,
            maskMode: 'inside',
          };
          draftRef.current = base;
          setDraft(base);
        },
        onPanResponderMove: (e) => {
          const g = gesture.current;
          if (!g) return;
          const { imageWidth: iw, imageHeight: ih } = latest.current;
          const pt = toImage(e);
          if (g.type === 'draw') {
            const d = draftRef.current;
            if (!d) return;
            let next: Roi;
            if (d.shape === 'free' || d.shape === 'polyline') {
              const pts = d.points ?? [];
              const last = pts[pts.length - 1];
              if (last && dist(pt, last) < 3) return; // thin out points
              if (pts.length >= 500) return;
              const points = [...pts, pt];
              next = { ...d, points, ...bboxOf(points) };
            } else if (d.shape === 'line') {
              const points = [g.start, pt];
              next = { ...d, points, ...bboxOf(points) };
            } else {
              next = {
                ...d,
                x: Math.min(g.start.x, pt.x),
                y: Math.min(g.start.y, pt.y),
                width: Math.abs(pt.x - g.start.x),
                height: Math.abs(pt.y - g.start.y),
              };
            }
            draftRef.current = next;
            setDraft(next);
          } else if (g.type === 'move') {
            const dx = clamp(pt.x - g.start.x, -g.orig.x, iw - (g.orig.x + g.orig.width));
            const dy = clamp(pt.y - g.start.y, -g.orig.y, ih - (g.orig.y + g.orig.height));
            updateRoi({
              ...g.orig,
              x: g.orig.x + dx,
              y: g.orig.y + dy,
              points: g.orig.points?.map((p) => ({ x: p.x + dx, y: p.y + dy })),
            });
          } else if (g.type === 'resize') {
            const o = g.orig;
            if (o.shape === 'rotated-rect') {
              const c = centerOf(o);
              const local = rotatePoint(pt, c, -(o.angle ?? 0));
              const sx = g.corner.includes('e') ? 1 : -1;
              const sy = g.corner.includes('s') ? 1 : -1;
              const halfW = Math.max(MIN_SIZE / 2, sx * (local.x - c.x));
              const halfH = Math.max(MIN_SIZE / 2, sy * (local.y - c.y));
              const shift = rotatePoint(
                { x: c.x + sx * (halfW - o.width / 2), y: c.y + sy * (halfH - o.height / 2) },
                c, o.angle ?? 0,
              );
              updateRoi({ ...o, x: shift.x - halfW, y: shift.y - halfH, width: halfW * 2, height: halfH * 2 });
            } else {
              const corners = cornersOf(o);
              const opposite: Record<Corner, Corner> = { nw: 'se', ne: 'sw', sw: 'ne', se: 'nw' };
              const fixed = corners[opposite[g.corner]];
              const x = Math.min(fixed.x, pt.x);
              const y = Math.min(fixed.y, pt.y);
              updateRoi({
                ...o, x, y,
                width: Math.max(MIN_SIZE, Math.abs(pt.x - fixed.x)),
                height: Math.max(MIN_SIZE, Math.abs(pt.y - fixed.y)),
              });
            }
          } else if (g.type === 'rotate') {
            const c = centerOf(g.orig);
            let angle = (Math.atan2(pt.y - c.y, pt.x - c.x) * 180) / Math.PI + 90;
            angle = ((angle + 540) % 360) - 180;
            const snapped = Math.round(angle / 15) * 15;
            if (Math.abs(angle - snapped) <= 4) angle = snapped; // gentle snap every 15 degrees
            updateRoi({ ...g.orig, angle });
          }
        },
        onPanResponderRelease: () => {
          const g = gesture.current;
          gesture.current = null;
          setActiveDrawing(false);
          if (g?.type !== 'draw') return;
          const d = draftRef.current;
          draftRef.current = null;
          setDraft(null);
          if (!d) return;
          const tooSmall =
            d.shape === 'free'
              ? (d.points?.length ?? 0) < 3
              : d.shape === 'line'
                ? dist(d.points?.[0] ?? d, d.points?.[1] ?? d) < MIN_SIZE
                : d.shape === 'polyline'
                  ? (d.points?.length ?? 0) < 2 || Math.hypot(d.width, d.height) < MIN_SIZE
                  : d.width < MIN_SIZE || d.height < MIN_SIZE;
          if (tooSmall) {
            setSelectedId(null); // a tap on empty space just deselects
            return;
          }
          const { props: p } = latest.current;
          p.onChange([...p.rois, roundRoi(d)]);
          setSelectedId(d.id);
        },
        onPanResponderTerminate: () => {
          gesture.current = null;
          draftRef.current = null;
          setDraft(null);
          setActiveDrawing(false);
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const renderSegment = (a: Point, b: Point, thickness: number, color: string, key: string) => {
    const length = Math.hypot((b.x - a.x) * scale, (b.y - a.y) * scale);
    const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    return (
      <View
        key={key}
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: ((a.x + b.x) / 2) * scale - length / 2,
          top: ((a.y + b.y) / 2) * scale - thickness / 2,
          width: length,
          height: thickness,
          borderRadius: thickness / 2,
          backgroundColor: color,
          transform: [{ rotate: `${angle}deg` }],
        }}
      />
    );
  };

  const renderRoi = (roi: Roi, isDraft: boolean) => {
    const isSelected = !isDraft && roi.id === selectedId;
    const palette=['#1976d2','#d32f2f','#388e3c','#f57c00','#7b1fa2','#0097a7','#c2185b','#5d4037'];const idx=props.rois.findIndex(r=>r.id===roi.id);const color=palette[Math.max(0,idx)%palette.length];
    const fill = isSelected ? 'rgba(211,47,47,0.12)' : 'rgba(25,118,210,0.12)';
    const borderWidth = isSelected ? 3 : 2;
    const common = {
      position: 'absolute' as const,
      left: roi.x * scale,
      top: roi.y * scale,
      width: Math.max(2, roi.width * scale),
      height: Math.max(2, roi.height * scale),
      borderWidth,
      borderColor: color,
      borderStyle: isDraft ? ('dashed' as const) : ('solid' as const),
      backgroundColor: fill,
    };
    let shapeView: React.ReactNode = null;
    if (roi.shape === 'rect' || roi.shape === 'rotated-rect' || roi.shape === 'region') { // region: bounding box only (runs not drawn)
      shapeView = (
        <View
          pointerEvents="none"
          style={{ ...common, transform: roi.shape === 'rotated-rect' ? [{ rotate: `${roi.angle ?? 0}deg` }] : undefined }}
        />
      );
    } else if (roi.shape === 'circle' || roi.shape === 'annulus') {
      shapeView = (
        <>
          <View pointerEvents="none" style={{ ...common, borderRadius: 9999 }} />
          {roi.shape === 'annulus' && (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                left: (roi.x + (roi.width * (1 - (roi.innerRadius ?? 0.5))) / 2) * scale,
                top: (roi.y + (roi.height * (1 - (roi.innerRadius ?? 0.5))) / 2) * scale,
                width: roi.width * (roi.innerRadius ?? 0.5) * scale,
                height: roi.height * (roi.innerRadius ?? 0.5) * scale,
                borderWidth,
                borderColor: color,
                borderRadius: 9999,
              }}
            />
          )}
        </>
      );
    } else if (roi.shape === 'free' || roi.shape === 'polygon') {
      const pts = roi.points ?? [];
      shapeView = (
        <>
          {pts.map((p, i) => renderSegment(p, pts[(i + 1) % pts.length], borderWidth, color, `${roi.id}-seg-${i}`))}
          {pts.filter((_, i) => i % 8 === 0).map((p, i) => (
            <View
              key={`${roi.id}-pt-${i}`}
              pointerEvents="none"
              style={{
                position: 'absolute', left: p.x * scale - 3, top: p.y * scale - 3,
                width: 6, height: 6, borderRadius: 3, backgroundColor: color,
              }}
            />
          ))}
        </>
      );
    } else if (roi.shape === 'line' || roi.shape === 'polyline') {
      const pts = roi.points ?? [];
      const thickness = Math.max(2, (roi.lineWidth ?? 8) * scale);
      shapeView = pts.length >= 2 ? (
        <>
          {pts.map((p, i) => (i > 0
            ? renderSegment(pts[i - 1], p, thickness, color, `${roi.id}-line-${i}`)
            : null))}
        </>
      ) : null;
    }
    return (
      <React.Fragment key={roi.id}>
        {shapeView}
      </React.Fragment>
    );
  };

  const renderHandles = () => {
    if (!selected || (selected.shape !== 'rect' && selected.shape !== 'circle' && selected.shape !== 'rotated-rect')) return null;
    const corners = cornersOf(selected);
    const handle = (p: Point, key: string, fillColor: string) => (
      <View
        key={key}
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: p.x * scale - 9, top: p.y * scale - 9,
          width: 18, height: 18, borderRadius: 9,
          backgroundColor: fillColor, borderWidth: 2, borderColor: '#d32f2f',
        }}
      />
    );
    return (
      <>
        {selected.shape === 'rotated-rect' && (
          <>
            {renderSegment(
              rotatePoint({ x: centerOf(selected).x, y: selected.y }, centerOf(selected), selected.angle ?? 0),
              rotateHandlePos(selected, 28 / scale),
              2, '#d32f2f', 'rotate-stem',
            )}
            {handle(rotateHandlePos(selected, 28 / scale), 'rotate', '#ffecb3')}
          </>
        )}
        {(Object.keys(corners) as Corner[]).map((k) => handle(corners[k], k, 'white'))}
      </>
    );
  };

  const gridLines = useMemo(() => {
    const lines: React.ReactNode[] = [];
    for (let x = 32; x < imageWidth; x += 32) {
      lines.push(<View key={`v${x}`} pointerEvents="none" style={{ position: 'absolute', left: x * scale, top: 0, width: 1, height: canvasHeight, backgroundColor: '#e3edf7' }} />);
    }
    for (let y = 32; y < imageHeight; y += 32) {
      lines.push(<View key={`h${y}`} pointerEvents="none" style={{ position: 'absolute', left: 0, top: y * scale, width: canvasWidth, height: 1, backgroundColor: '#e3edf7' }} />);
    }
    return lines;
  }, [canvasWidth, canvasHeight, imageWidth, imageHeight, scale]);

  const adjust = (patch: Partial<Roi>) => {
    if (!selected) return;
    const next = { ...selected, ...patch };
    if (patch.x !== undefined || patch.y !== undefined) {
      const dx = next.x - selected.x;
      const dy = next.y - selected.y;
      next.points = selected.points?.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    }
    props.onChange(props.rois.map((r) => (r.id === selected.id ? roundRoi(next) : r)));
  };

  const numberRow = (label: string, value: number, onStep: (delta: number) => void, unit = 'px') => (
    <View style={styles.numberRow} key={label}>
      <Text style={styles.numberLabel}>{label}</Text>
      <RepeatStepButton label="−" onTap={() => onStep(-1)} onRepeat={() => onStep(-10)} />
      <Text style={styles.numberValue}>{Math.round(value * 10) / 10}{unit}</Text>
      <RepeatStepButton label="＋" onTap={() => onStep(1)} onRepeat={() => onStep(10)} />
    </View>
  );

  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{props.title ?? 'ROI編集'}</Text>
      {allowedModes.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {MODES.filter((m) => allowedModes.includes(m.mode)).map((m) => (
          <Pressable key={m.mode} style={[styles.chip, mode === m.mode && styles.chipActive]} onPress={() => setMode(m.mode)}>
            <Text>{m.label}</Text>
          </Pressable>
        ))}
      </ScrollView>}
      <Text style={styles.meta}>{props.hint ?? `${MODES.find((m) => m.mode === mode)?.hint}。既存ROIはタップで選択、ドラッグで移動できます。`}</Text>
      <View style={styles.numberRow}>
        <Pressable style={styles.chip} onPress={() => setZoom((z) => Math.max(0.25, z / 1.5))}><Text>縮小</Text></Pressable>
        <Pressable style={styles.chip} onPress={() => setZoom(1)}><Text>フィット</Text></Pressable>
        <Pressable style={styles.chip} onPress={() => setZoom((z) => Math.min(8, z * 1.5))}><Text>拡大</Text></Pressable>
        <Text style={styles.meta}>{Math.round(zoom * 100)}%</Text>
      </View>

      <ScrollView horizontal scrollEnabled={!drawing} nestedScrollEnabled onLayout={(e) => setCanvasWidth(e.nativeEvent.layout.width)}>
      <View
        style={[styles.canvas, { height: canvasHeight, width: canvasWidth * zoom }]}
        {...panResponder.panHandlers}
      >
        {props.imageUri ? (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <Image source={{ uri: props.imageUri }} style={StyleSheet.absoluteFill} resizeMode="stretch" />
          </View>
        ) : (
          gridLines
        )}
        {props.rois.map((roi) => renderRoi(roi, false))}
        {draft && renderRoi(draft, true)}
        {renderHandles()}
      </View>
      </ScrollView>

      {props.rois.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {props.rois.map((roi) => (
            <View key={roi.id} style={[styles.roiChip, roi.id === selectedId && styles.chipActive]}>
              <Pressable onPress={() => setSelectedId(roi.id)}>
                <Text><Text style={{color:['#1976d2','#d32f2f','#388e3c','#f57c00','#7b1fa2','#0097a7','#c2185b','#5d4037'][props.rois.findIndex(r=>r.id===roi.id)%8]}}>■</Text> {roi.name}（{SHAPE_LABELS[roi.shape]}）</Text>
              </Pressable>
              <Pressable
                hitSlop={8}
                onPress={() => {
                  props.onChange(props.rois.filter((r) => r.id !== roi.id));
                  if (selectedId === roi.id) setSelectedId(null);
                }}
              >
                <Text style={styles.deleteText}>×</Text>
              </Pressable>
            </View>
          ))}
        </ScrollView>
      )}

      {(mode === 'line' || mode === 'polyline' || selected?.shape === 'line' || selected?.shape === 'polyline') && (
        <View style={styles.numberRow}>
          <Text style={styles.numberLabel}>線の太さ</Text>
          <Pressable style={styles.stepButton} onPress={() => {
            const v = Math.max(1, (selected?.lineWidth ?? lineWidth) - 1);
            setLineWidth(v);
            if (selected?.shape === 'line' || selected?.shape === 'polyline') adjust({ lineWidth: v });
          }}>
            <Text style={styles.stepText}>−</Text>
          </Pressable>
          <Text style={styles.numberValue}>{selected?.shape === 'line' || selected?.shape === 'polyline' ? selected.lineWidth ?? 8 : lineWidth}px</Text>
          <Pressable style={styles.stepButton} onPress={() => {
            const v = Math.min(100, (selected?.lineWidth ?? lineWidth) + 1);
            setLineWidth(v);
            if (selected?.shape === 'line' || selected?.shape === 'polyline') adjust({ lineWidth: v });
          }}>
            <Text style={styles.stepText}>＋</Text>
          </Pressable>
        </View>
      )}

      {selected ? (
        <View style={styles.panel}>
          <View style={styles.row}>
            {!props.hideIdentityFields && <TextInput
              style={[styles.input, styles.nameInput]}
              value={selected.name}
              onChangeText={(name) => adjust({ name })}
              autoCapitalize="none"
              autoCorrect={false}
            />}
            <Pressable
              style={styles.deleteButton}
              onPress={() => {
                props.onChange(props.rois.filter((r) => r.id !== selected.id));
                setSelectedId(null);
              }}
            >
              <Text style={styles.deleteButtonText}>削除</Text>
            </Pressable>
          </View>
          {!props.hideIdentityFields && <View style={styles.row}>
            <Text style={styles.label}>対象範囲</Text>
            {(['inside', 'outside'] as const).map((m) => (
              <Pressable
                key={m}
                style={[styles.chip, selected.maskMode === m && styles.chipActive]}
                onPress={() => adjust({ maskMode: m })}
              >
                <Text>{m === 'inside' ? '内側' : '外側'}</Text>
              </Pressable>
            ))}
          </View>}
          {numberRow('x', selected.x, (d) => adjust({ x: clamp(selected.x + d, 0, imageWidth - selected.width) }))}
          {numberRow('y', selected.y, (d) => adjust({ y: clamp(selected.y + d, 0, imageHeight - selected.height) }))}
          {(selected.shape === 'rect' || selected.shape === 'circle' || selected.shape === 'rotated-rect' || selected.shape === 'annulus') && (
            <>
              {numberRow('幅', selected.width, (d) => adjust({ width: Math.max(MIN_SIZE, selected.width + d) }))}
              {numberRow('高さ', selected.height, (d) => adjust({ height: Math.max(MIN_SIZE, selected.height + d) }))}
            </>
          )}
          {selected.shape === 'rotated-rect' &&
            numberRow('角度', selected.angle ?? 0, (d) => adjust({ angle: ((selected.angle ?? 0) + d + 540) % 360 - 180 }), '°')}
          <Text style={styles.meta}>微調整はボタン（タップで1、長押しで連続10ずつ）で動きます。</Text>
        </View>
      ) : (
        <Text style={styles.meta}>{props.emptyText ?? 'ROIが選択されていません。描くか、一覧から選んでください。'}</Text>
      )}
    </View>
  );
}

export default RoiEditor;

const styles = StyleSheet.create({
  card: { backgroundColor: 'white', borderRadius: 12, padding: 14, gap: 10, elevation: 2 },
  cardTitle: { fontSize: 17, fontWeight: '700' },
  meta: { color: '#555', fontSize: 12 },
  label: { fontWeight: '600' },
  canvas: {
    width: '100%',
    backgroundColor: '#fafcfe',
    borderWidth: 1,
    borderColor: '#bbb',
    borderRadius: 8,
    overflow: 'hidden',
  },
  chip: {
    backgroundColor: '#e3edf7', borderRadius: 16,
    paddingHorizontal: 12, paddingVertical: 8, marginRight: 8,
  },
  chipActive: { backgroundColor: '#90caf9' },
  roiChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: '#e3edf7', borderRadius: 16,
    paddingHorizontal: 12, paddingVertical: 8, marginRight: 8,
  },
  deleteText: { color: '#c62828', fontSize: 16, fontWeight: '700' },
  panel: { gap: 8, borderTopWidth: 1, borderTopColor: '#e0e0e0', paddingTop: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  nameInput: { flex: 1 },
  deleteButton: { backgroundColor: '#d32f2f', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10 },
  deleteButtonText: { color: '#ffffff', fontWeight: '700' },
  numberRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  numberLabel: { width: 64, fontWeight: '600' },
  numberValue: { minWidth: 72, textAlign: 'center', fontVariant: ['tabular-nums'] },
  stepButton: {
    width: 44, height: 40, borderRadius: 8,
    backgroundColor: '#e3edf7', alignItems: 'center', justifyContent: 'center',
  },
  stepText: { fontSize: 18, fontWeight: '700' },
});
