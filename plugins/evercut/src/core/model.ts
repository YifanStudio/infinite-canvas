// 同步来源：evercut/src/core/model.ts（EverCut 独立版核心层）。插件内副本，改核心逻辑请先改独立版再同步过来。
// EverCut 工程模型（核心层，不依赖 Electron 外壳）
// 接口纪律见方案 4.5：schemaVersion、素材 id+相对路径+source、帧记账。
export type TrackKind = 'overlay' | 'subtitle' | 'main' | 'voice' | 'bgm';
export interface AssetSource { projectId: string; nodeId: string; storageKey: string }
export interface Asset {
  id: string; name: string;
  path: string;            // 相对工程目录的相对路径（主引用）
  absolutePath?: string;   // 定位兜底
  kind: 'video' | 'audio' | 'image';
  durationFrames: number; width?: number; height?: number;
  hasAudio: boolean; source: AssetSource | null;
}
export interface Clip {
  id: string; assetId: string | null; trackId: string;
  startFrame: number; durationFrames: number; sourceInFrame: number;
  speed: number; volumeDb: number; fadeInFrames: number; fadeOutFrames: number;
  reverse?: boolean; freeze?: boolean;
  transitionIn?: { type: 'fade' | 'dissolve' | 'black'; durationFrames: number } | null;
  text?: string;            // 字幕轨
  transform?: { x: number; y: number; scale: number; opacity: number }; // 叠加轨
}
export interface Track { id: string; kind: TrackKind; name: string; muted?: boolean; hidden?: boolean }
export interface SubtitleStyle { fontSize: number; color: string; outline: number; bottomMargin: number }
export interface Project {
  schemaVersion: 1; id: string; name: string;
  settings: { width: number; height: number; fps: number; sampleRate: number };
  subtitleStyle: SubtitleStyle;
  assets: Asset[]; tracks: Track[]; clips: Clip[];
  createdAt: string; updatedAt: string;
}
export const TRACK_ORDER: TrackKind[] = ['overlay', 'subtitle', 'main', 'voice', 'bgm'];
export const TRACK_NAMES: Record<TrackKind, string> = {
  overlay: '叠加', subtitle: '字幕', main: '主视频', voice: '配音', bgm: 'BGM',
};
let seq = 0;
export function uid(prefix = 'id'): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}${seq.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}
export function createProject(name = '未命名工程', width = 720, height = 1280, fps = 30): Project {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1, id: uid('proj'), name,
    settings: { width, height, fps, sampleRate: 48000 },
    subtitleStyle: { fontSize: 42, color: '#FFFFFF', outline: 3, bottomMargin: 180 },
    assets: [], clips: [],
    tracks: TRACK_ORDER.map((kind) => ({ id: `track_${kind}`, kind, name: TRACK_NAMES[kind] })),
    createdAt: now, updatedAt: now,
  };
}
export function projectDurationFrames(p: Project): number {
  return p.clips.reduce((m, c) => Math.max(m, c.startFrame + c.durationFrames), 0);
}
export function validateProject(p: Project): string[] {
  const errs: string[] = [];
  if (p.schemaVersion !== 1) errs.push(`不支持的 schemaVersion: ${p.schemaVersion}`);
  const assetIds = new Set(p.assets.map((a) => a.id));
  const trackIds = new Set(p.tracks.map((t) => t.id));
  for (const c of p.clips) {
    if (!trackIds.has(c.trackId)) errs.push(`片段 ${c.id} 轨道不存在`);
    if (c.assetId && !assetIds.has(c.assetId)) errs.push(`片段 ${c.id} 素材不存在`);
    if (c.durationFrames <= 0) errs.push(`片段 ${c.id} 时长必须 > 0`);
    if (c.startFrame < 0 || c.sourceInFrame < 0) errs.push(`片段 ${c.id} 帧位置不能为负`);
    if (!(c.speed > 0)) errs.push(`片段 ${c.id} 变速必须 > 0`);
  }
  for (const t of p.tracks) {
    const cs = p.clips.filter((c) => c.trackId === t.id).sort((a, b) => a.startFrame - b.startFrame);
    for (let i = 1; i < cs.length; i++) {
      if (cs[i].startFrame < cs[i - 1].startFrame + cs[i - 1].durationFrames)
        errs.push(`轨道 ${t.name} 片段重叠: ${cs[i - 1].id} / ${cs[i].id}`);
    }
  }
  return errs;
}
/** 素材清单导入通道（4.5 第 5 条）：手动导入与 Everboard 传清单走同一入口。 */
export interface ManifestItem { path: string; absolutePath?: string; source?: AssetSource | null }
export interface ProbedInfo { kind: Asset['kind']; durationSec: number; width?: number; height?: number; hasAudio: boolean }
export function importManifest(p: Project, items: ManifestItem[], probe: (item: ManifestItem) => ProbedInfo): Asset[] {
  const added: Asset[] = [];
  for (const item of items) {
    const info = probe(item);
    const name = item.path.split(/[\\/]/).pop() || item.path;
    const asset: Asset = {
      id: uid('asset'), name, path: item.path, absolutePath: item.absolutePath,
      kind: info.kind, width: info.width, height: info.height, hasAudio: info.hasAudio,
      durationFrames: Math.max(1, Math.round(info.durationSec * p.settings.fps)),
      source: item.source ?? null,
    };
    p.assets.push(asset); added.push(asset);
  }
  p.updatedAt = new Date().toISOString();
  return added;
}
