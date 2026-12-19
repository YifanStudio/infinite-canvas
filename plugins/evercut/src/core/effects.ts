// 同步来源：evercut/src/core/effects.ts（独立版核心层）。插件内副本，仅 import 后缀适配。
// 效果层纯函数：关键帧插值、调色预设、CSS 预览滤镜、FFmpeg 滤镜链生成。
// 预览与导出共用同一组归一化参数；CSS 与 FFmpeg 实现不同，观感对齐、非像素全等。
import type { Clip, ColorGrade, Keyframe, Transform } from './model';
import { NEUTRAL_COLOR } from './model';

export const defaultTransform = (trackKind: string): Transform =>
  trackKind === 'overlay' ? { x: 0.65, y: 0.05, scale: 0.3, opacity: 1 } : { x: 0, y: 0, scale: 1, opacity: 1 };

const sortedKfs = (c: Clip): Keyframe[] => [...(c.keyframes ?? [])].sort((a, b) => a.frame - b.frame);
const easeU = (u: number, easing: string) => (easing === 'ease' ? u * u * (3 - 2 * u) : u);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

/** 片段内 frame 帧处的变换（无关键帧返回基础变换）。 */
export function transformAt(c: Clip, frame: number, trackKind = 'main'): Transform {
  const base = c.transform ?? defaultTransform(trackKind);
  const kfs = sortedKfs(c);
  if (!kfs.length) return { ...base };
  if (frame <= kfs[0].frame) return pick(kfs[0]);
  const last = kfs[kfs.length - 1];
  if (frame >= last.frame) return pick(last);
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i], b = kfs[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      const u = easeU((frame - a.frame) / Math.max(1, b.frame - a.frame), a.easing);
      return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), scale: lerp(a.scale, b.scale, u), opacity: lerp(a.opacity, b.opacity, u) };
    }
  }
  return pick(last);
}
const pick = (k: Keyframe): Transform => ({ x: k.x, y: k.y, scale: k.scale, opacity: k.opacity });

export const COLOR_PRESETS: Record<string, ColorGrade> = {
  '原片': { ...NEUTRAL_COLOR },
  '电影感': { brightness: -0.03, contrast: 1.12, saturation: 0.88, temperature: 0.15, sharpen: 0.2, preset: '电影感', lut: null },
  '清透': { brightness: 0.05, contrast: 1.05, saturation: 1.12, temperature: -0.1, sharpen: 0.3, preset: '清透', lut: null },
  '暖阳': { brightness: 0.04, contrast: 1.02, saturation: 1.08, temperature: 0.45, sharpen: 0.1, preset: '暖阳', lut: null },
  '冷调': { brightness: 0.01, contrast: 1.06, saturation: 0.92, temperature: -0.45, sharpen: 0.2, preset: '冷调', lut: null },
  '黑白': { brightness: 0, contrast: 1.1, saturation: 0, temperature: 0, sharpen: 0.25, preset: '黑白', lut: null },
  '复古': { brightness: 0.02, contrast: 0.95, saturation: 0.75, temperature: 0.3, sharpen: 0, preset: '复古', lut: null },
};
export const colorOf = (c: Clip): ColorGrade => ({ ...NEUTRAL_COLOR, ...(c.color ?? {}) });
export const isNeutralColor = (g: ColorGrade) =>
  !g.brightness && g.contrast === 1 && g.saturation === 1 && !g.temperature && !g.sharpen && !g.lut;

/** CSS 预览滤镜（色温用 sepia/hue-rotate 近似，锐化 CSS 无对应故忽略）。 */
export function cssFilter(g: ColorGrade): string {
  const parts = [`brightness(${(1 + g.brightness).toFixed(3)})`, `contrast(${g.contrast.toFixed(3)})`, `saturate(${g.saturation.toFixed(3)})`];
  if (g.temperature > 0) parts.push(`sepia(${(g.temperature * 0.35).toFixed(3)})`);
  else if (g.temperature < 0) parts.push(`sepia(${(-g.temperature * 0.18).toFixed(3)})`, `hue-rotate(${Math.round(-g.temperature * 18)}deg)`);
  return parts.join(' ');
}

const f4 = (n: number) => Number(n.toFixed(4)).toString();
/** FFmpeg 调色链（不含 LUT 文件解析，lutPath 由执行层落盘后传入）。 */
export function ffmpegColorChain(g: ColorGrade, lutPath?: string): string {
  if (isNeutralColor(g)) return '';
  const parts: string[] = [];
  if (g.brightness || g.contrast !== 1 || g.saturation !== 1)
    parts.push(`eq=brightness=${f4(g.brightness)}:contrast=${f4(g.contrast)}:saturation=${f4(g.saturation)}`);
  if (g.temperature) parts.push(`colortemperature=temperature=${Math.round(6500 - 2000 * g.temperature)}:mix=1:pl=0`);
  if (lutPath) parts.push(`lut3d=file='${lutPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}':interp=tetrahedral`);
  if (g.sharpen) parts.push(`unsharp=5:5:${f4(g.sharpen * 1.5)}:5:5:0`);
  return parts.join(',');
}

/**
 * 关键帧属性的 FFmpeg 表达式。frameVar 为片段内帧号表达式（如 'n' 或 '(t-1.5)*30'）。
 * 无关键帧返回基础值常量。
 */
export function keyframeExpr(c: Clip, prop: keyof Transform, frameVar: string, trackKind = 'main'): string {
  const base = c.transform ?? defaultTransform(trackKind);
  const kfs = sortedKfs(c);
  if (!kfs.length) return f4(base[prop]);
  let expr = f4(kfs[kfs.length - 1][prop]);
  for (let i = kfs.length - 2; i >= 0; i--) {
    const a = kfs[i], b = kfs[i + 1];
    const u = `((${frameVar})-${a.frame})/${Math.max(1, b.frame - a.frame)}`;
    const eased = a.easing === 'ease' ? `(${u})*(${u})*(3-2*(${u}))` : `(${u})`;
    expr = `if(lt(${frameVar},${b.frame}),${f4(a[prop])}+(${f4(b[prop])}-${f4(a[prop])})*${eased},${expr})`;
  }
  return `if(lt(${frameVar},${kfs[0].frame}),${f4(kfs[0][prop])},${expr})`;
}
export const hasKeyframes = (c: Clip) => (c.keyframes?.length ?? 0) > 0;
export const transformIsIdentity = (c: Clip, trackKind = 'main') => {
  if (hasKeyframes(c)) return false;
  const t = c.transform ?? defaultTransform(trackKind);
  const d = defaultTransform(trackKind);
  return t.x === d.x && t.y === d.y && t.scale === d.scale && t.opacity === d.opacity;
};
