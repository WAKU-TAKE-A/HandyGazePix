// Pure TypeScript multi-object entity tracker (SORT/ByteTrack-style)
// operating directly on run-length RetRoi regions. Zero native dependencies:
// works with ANY RetRoi-producing block (area, blob, geometry, mask-op, ocr,
// barcode, pose-mlkit, face, object-mlkit, onnx-detection, onnx-segmentation).
import { regionStats } from './region';
import type { RunLengthRegion } from './types';

export type CrossLineMode =
  | 'none'
  | 'vertical-right-to-left'
  | 'vertical-left-to-right'
  | 'horizontal-top-to-bottom'
  | 'horizontal-bottom-to-top';

export type TrackOutputMode = 'active' | 'crossed';

export interface TrackerOptions {
  iouThreshold: number;
  maxDistanceRatio: number;
  maxMissed: number;
  minHits: number;
  crossLine: CrossLineMode;
  linePosition: number;
  outputMode: TrackOutputMode;
}

export interface TrackEntity {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  area: number;
  centroidX: number;
  centroidY: number;
  prevX: number;
  prevY: number;
  dx: number;
  dy: number;
  age: number;
  hits: number;
  missed: number;
  crossed: boolean;
  crossedFrame: boolean;
}

export interface TrackerUpdateResult {
  tracks: TrackEntity[];
  crossedTracks: TrackEntity[];
  enteredIds: number[];
  exitedIds: number[];
  totalCrossed: number;
  outputRegions: RunLengthRegion[];
}

interface InternalTrack {
  entity: TrackEntity;
  lastRegion: RunLengthRegion;
}

function boxIou(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number {
  const x0 = Math.max(ax, bx);
  const y0 = Math.max(ay, by);
  const x1 = Math.min(ax + aw, bx + bw);
  const y1 = Math.min(ay + ah, by + bh);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = aw * ah + bw * bh - inter;
  return union > 0 ? inter / union : 0;
}

function didCrossLine(
  prevX: number,
  prevY: number,
  currX: number,
  currY: number,
  frameWidth: number,
  frameHeight: number,
  crossLine: CrossLineMode,
  linePosition: number,
): boolean {
  if (crossLine === 'none') return false;
  const pos = Math.max(0, Math.min(1, Number.isFinite(linePosition) ? linePosition : 0.5));
  if (crossLine === 'vertical-right-to-left') {
    const lineX = frameWidth * pos;
    return prevX >= lineX && currX < lineX;
  }
  if (crossLine === 'vertical-left-to-right') {
    const lineX = frameWidth * pos;
    return prevX <= lineX && currX > lineX;
  }
  if (crossLine === 'horizontal-top-to-bottom') {
    const lineY = frameHeight * pos;
    return prevY <= lineY && currY > lineY;
  }
  if (crossLine === 'horizontal-bottom-to-top') {
    const lineY = frameHeight * pos;
    return prevY >= lineY && currY < lineY;
  }
  return false;
}

export class EntityTracker {
  private nextId = 1;
  private tracks: InternalTrack[] = [];
  private totalCrossed = 0;

  reset(): void {
    this.nextId = 1;
    this.tracks = [];
    this.totalCrossed = 0;
  }

  update(
    regions: RunLengthRegion[],
    frameWidth: number,
    frameHeight: number,
    rawOpts: Partial<TrackerOptions>,
  ): TrackerUpdateResult {
    const iouThreshold = Math.max(0, Math.min(1, Number.isFinite(rawOpts.iouThreshold) ? rawOpts.iouThreshold! : 0.2));
    const maxDistanceRatio = Math.max(0, Number.isFinite(rawOpts.maxDistanceRatio) ? rawOpts.maxDistanceRatio! : 0.35);
    const maxMissed = Math.max(0, Math.round(Number.isFinite(rawOpts.maxMissed) ? rawOpts.maxMissed! : 3));
    const minHits = Math.max(1, Math.round(Number.isFinite(rawOpts.minHits) ? rawOpts.minHits! : 1));
    const crossLine: CrossLineMode = rawOpts.crossLine ?? 'none';
    const linePosition = Number.isFinite(rawOpts.linePosition) ? rawOpts.linePosition! : 0.5;
    const outputMode: TrackOutputMode = rawOpts.outputMode === 'crossed' ? 'crossed' : 'active';

    const dets = regions
      .map((region) => ({ region, st: regionStats(region) }))
      .filter((d) => d.st.area > 0 && d.st.width > 0 && d.st.height > 0);

    const matchedTracks = new Set<number>();
    const matchedDets = new Set<number>();
    const pairs: [number, number][] = [];

    // Stage 1: greedy IoU matching (highest IoU first).
    const iouCandidates: { ti: number; di: number; iou: number }[] = [];
    for (let ti = 0; ti < this.tracks.length; ti++) {
      const te = this.tracks[ti].entity;
      for (let di = 0; di < dets.length; di++) {
        const ds = dets[di].st;
        const iou = boxIou(te.x, te.y, te.width, te.height, ds.x, ds.y, ds.width, ds.height);
        if (iou >= iouThreshold) iouCandidates.push({ ti, di, iou });
      }
    }
    iouCandidates.sort((a, b) => b.iou - a.iou);
    for (const c of iouCandidates) {
      if (matchedTracks.has(c.ti) || matchedDets.has(c.di)) continue;
      matchedTracks.add(c.ti);
      matchedDets.add(c.di);
      pairs.push([c.ti, c.di]);
    }

    // Stage 2: greedy centroid-distance matching for remaining items.
    const diag = Math.hypot(Math.max(1, frameWidth), Math.max(1, frameHeight));
    const maxDist = maxDistanceRatio * diag;
    if (maxDist > 0) {
      const distCandidates: { ti: number; di: number; dist: number }[] = [];
      for (let ti = 0; ti < this.tracks.length; ti++) {
        if (matchedTracks.has(ti)) continue;
        const te = this.tracks[ti].entity;
        for (let di = 0; di < dets.length; di++) {
          if (matchedDets.has(di)) continue;
          const ds = dets[di].st;
          const dist = Math.hypot(ds.centroidX - te.centroidX, ds.centroidY - te.centroidY);
          if (dist <= maxDist) distCandidates.push({ ti, di, dist });
        }
      }
      distCandidates.sort((a, b) => a.dist - b.dist);
      for (const c of distCandidates) {
        if (matchedTracks.has(c.ti) || matchedDets.has(c.di)) continue;
        matchedTracks.add(c.ti);
        matchedDets.add(c.di);
        pairs.push([c.ti, c.di]);
      }
    }

    // Reset per-frame flag.
    for (const tr of this.tracks) tr.entity.crossedFrame = false;

    const matchedActiveRegions: RunLengthRegion[] = [];
    const crossedRegions: RunLengthRegion[] = [];
    const crossedTracks: TrackEntity[] = [];

    // Update matched tracks.
    for (const [ti, di] of pairs) {
      const tr = this.tracks[ti];
      const { region, st } = dets[di];
      const prevX = tr.entity.centroidX;
      const prevY = tr.entity.centroidY;
      tr.entity = {
        ...tr.entity,
        x: st.x,
        y: st.y,
        width: st.width,
        height: st.height,
        area: st.area,
        centroidX: st.centroidX,
        centroidY: st.centroidY,
        prevX,
        prevY,
        dx: st.centroidX - prevX,
        dy: st.centroidY - prevY,
        age: tr.entity.age + 1,
        hits: tr.entity.hits + 1,
        missed: 0,
        crossedFrame: false,
      };
      tr.lastRegion = region;

      if (tr.entity.hits >= minHits) {
        matchedActiveRegions.push(region);
        if (
          !tr.entity.crossed &&
          didCrossLine(prevX, prevY, st.centroidX, st.centroidY, frameWidth, frameHeight, crossLine, linePosition)
        ) {
          tr.entity.crossed = true;
          tr.entity.crossedFrame = true;
          this.totalCrossed++;
          crossedTracks.push({ ...tr.entity });
          crossedRegions.push(region);
        }
      }
    }

    // Age unmatched tracks and prune expired ones.
    const exitedIds: number[] = [];
    const survivors: InternalTrack[] = [];
    for (let ti = 0; ti < this.tracks.length; ti++) {
      const tr = this.tracks[ti];
      if (!matchedTracks.has(ti)) {
        tr.entity.missed += 1;
        tr.entity.age += 1;
        tr.entity.dx = 0;
        tr.entity.dy = 0;
        tr.entity.crossedFrame = false;
        if (tr.entity.missed > maxMissed) {
          exitedIds.push(tr.entity.id);
          continue;
        }
      }
      survivors.push(tr);
    }

    // Create new tracks for unmatched detections.
    const enteredIds: number[] = [];
    for (let di = 0; di < dets.length; di++) {
      if (matchedDets.has(di)) continue;
      const { region, st } = dets[di];
      const id = this.nextId++;
      enteredIds.push(id);
      const entity: TrackEntity = {
        id,
        x: st.x,
        y: st.y,
        width: st.width,
        height: st.height,
        area: st.area,
        centroidX: st.centroidX,
        centroidY: st.centroidY,
        prevX: st.centroidX,
        prevY: st.centroidY,
        dx: 0,
        dy: 0,
        age: 1,
        hits: 1,
        missed: 0,
        crossed: false,
        crossedFrame: false,
      };
      survivors.push({ entity, lastRegion: region });
      if (entity.hits >= minHits) {
        matchedActiveRegions.push(region);
      }
    }

    this.tracks = survivors;
    const confirmedTracks = this.tracks
      .filter((t) => t.entity.hits >= minHits)
      .map((t) => ({ ...t.entity }));

    return {
      tracks: confirmedTracks,
      crossedTracks,
      enteredIds,
      exitedIds,
      totalCrossed: this.totalCrossed,
      outputRegions: outputMode === 'crossed' ? crossedRegions : matchedActiveRegions,
    };
  }
}
