// 同步来源：evercut/src/core/timeline.ts（EverCut 独立版核心层）。插件内副本，改核心逻辑请先改独立版再同步过来；仅 import 后缀由 './model.ts' 改为 './model' 以适配插件 tsconfig。
// 时间线纯运算：分割/裁切/移动/波纹删除（不改原工程，返回新 clips 数组）
import type { Clip, Project } from './model';
import { uid } from './model';
import { transformAt } from './effects';
const clone = (cs: Clip[]): Clip[] => cs.map((c) => ({ ...c }));
export function splitClip(p: Project, clipId: string, atFrame: number): Clip[] {
  const out: Clip[] = [];
  for (const c of p.clips) {
    if (c.id !== clipId || atFrame <= c.startFrame || atFrame >= c.startFrame + c.durationFrames) { out.push({ ...c }); continue; }
    const leftDur = atFrame - c.startFrame;
    const kfs = c.keyframes ?? [];
    const boundary = kfs.length ? { ...transformAt(c, leftDur), frame: 0, easing: 'linear' as const } : null;
    out.push({ ...c, durationFrames: leftDur, fadeOutFrames: 0, transitionIn: c.transitionIn ?? null,
      keyframes: kfs.filter((k) => k.frame <= leftDur) });
    out.push({
      ...c, id: uid('clip'), startFrame: atFrame, durationFrames: c.durationFrames - leftDur,
      sourceInFrame: c.freeze ? c.sourceInFrame : c.sourceInFrame + Math.round(leftDur * c.speed),
      fadeInFrames: 0, transitionIn: null,
      keyframes: boundary ? [boundary, ...kfs.filter((k) => k.frame > leftDur).map((k) => ({ ...k, frame: k.frame - leftDur }))] : undefined,
    });
  }
  return out;
}
export function trimClip(p: Project, clipId: string, edge: 'in' | 'out', deltaFrames: number): Clip[] {
  return clone(p.clips).map((c) => {
    if (c.id !== clipId) return c;
    if (edge === 'out') return { ...c, durationFrames: Math.max(1, c.durationFrames + deltaFrames) };
    const d = Math.max(-c.sourceInFrame, Math.min(c.durationFrames - 1, deltaFrames));
    return { ...c, startFrame: c.startFrame + d, durationFrames: c.durationFrames - d, sourceInFrame: c.freeze ? c.sourceInFrame : c.sourceInFrame + Math.round(d * c.speed) };
  });
}
export function moveClip(p: Project, clipId: string, startFrame: number, trackId?: string): Clip[] {
  return clone(p.clips).map((c) => c.id === clipId
    ? { ...c, startFrame: Math.max(0, Math.round(startFrame)), trackId: trackId ?? c.trackId } : c);
}
export function deleteClip(p: Project, clipId: string, ripple: boolean): Clip[] {
  const target = p.clips.find((c) => c.id === clipId);
  if (!target) return clone(p.clips);
  return clone(p.clips).filter((c) => c.id !== clipId).map((c) =>
    ripple && c.trackId === target.trackId && c.startFrame >= target.startFrame + target.durationFrames
      ? { ...c, startFrame: c.startFrame - target.durationFrames } : c);
}
export function appendClip(p: Project, assetId: string, trackId: string, durationFrames: number): Clip {
  const end = p.clips.filter((c) => c.trackId === trackId)
    .reduce((m, c) => Math.max(m, c.startFrame + c.durationFrames), 0);
  return {
    id: uid('clip'), assetId, trackId, startFrame: end, durationFrames,
    sourceInFrame: 0, speed: 1, volumeDb: 0, fadeInFrames: 0, fadeOutFrames: 0, transitionIn: null,
  };
}
