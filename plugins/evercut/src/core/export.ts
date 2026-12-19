// 导出层·命令生成（纯函数，可单测）：工程 JSON -> FFmpeg 参数。执行在 node.ts。
// 写法依据 ffmpeg 技能：重编码裁切（不用 -c copy）、setpts+atempo 变速、
// scale+pad 保画幅、yuv420p + faststart 保兼容、CRF 质量档。
import type { Clip, Project } from './model';
import { projectDurationFrames, validateProject, TEXT_TEMPLATES } from './model';
import { colorOf, ffmpegColorChain, hasKeyframes, keyframeExpr, transformIsIdentity } from './effects';

export interface ExportOptions {
  outputPath: string;
  width?: number; height?: number;
  encoder?: 'auto' | 'nvenc' | 'x264';   // auto 由执行层探测后回填
  quality?: 'douyin' | 'master' | 'draft';
  loudnessTargetLufs?: number | null;    // 如 -14；null 不做响度标准化
  duckBgm?: boolean;
  fontFile?: string;                      // 字幕字体（执行层按平台给）
  resolvePath: (assetId: string) => string;
  resolveLutPath?: (clip: Clip) => string | undefined; // LUT 落盘路径（执行层提供）
}
export interface ExportCommand { args: string[]; durationFrames: number; durationSec: number; filterComplex: string }
const f3 = (n: number) => Number(n.toFixed(3)).toString();
function atempoChain(speed: number): string {
  const parts: string[] = []; let s = speed;
  while (s > 2) { parts.push('atempo=2.0'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  parts.push(`atempo=${f3(s)}`);
  return parts.join(',');
}
function escapeDrawtext(t: string): string {
  return t.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%').replace(/\n/g, ' ');
}
export function buildExportCommand(p: Project, opts: ExportOptions): ExportCommand {
  const errs = validateProject(p);
  if (errs.length) throw new Error('工程校验失败: ' + errs.join('; '));
  const fps = p.settings.fps;
  const W = opts.width ?? p.settings.width, H = opts.height ?? p.settings.height;
  const totalFrames = projectDurationFrames(p);
  if (!totalFrames) throw new Error('时间线为空');
  const trackKind = new Map(p.tracks.map((t) => [t.id, t.kind]));
  const muted = new Set(p.tracks.filter((t) => t.muted).map((t) => t.id));
  const hidden = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id));
  const byKind = (k: string) => p.clips.filter((c) => trackKind.get(c.trackId) === k)
    .sort((a, b) => a.startFrame - b.startFrame);
  const main = byKind('main'), overlay = hidden.size ? byKind('overlay').filter((c) => !hidden.has(c.trackId)) : byKind('overlay');
  const subs = byKind('subtitle').filter((c) => (c.text ?? '').trim());
  const voice = byKind('voice').filter((c) => !muted.has(c.trackId));
  const bgm = byKind('bgm').filter((c) => !muted.has(c.trackId));
  const mainAudio = main.filter((c) => !muted.has(c.trackId));

  const inputIndex = new Map<string, number>(); const inputs: string[] = [];
  const inputFor = (assetId: string) => {
    if (!inputIndex.has(assetId)) { inputIndex.set(assetId, inputs.length); inputs.push(opts.resolvePath(assetId)); }
    return inputIndex.get(assetId)!;
  };
  const assetOf = (c: Clip) => p.assets.find((a) => a.id === c.assetId);
  const fc: string[] = [];
  const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p`;
  // 调色 + 主轨变换链（关键帧表达式以片段内帧号 n 计；scale eval=frame + pad/crop 实测可用）
  const gradeChain = (c: Clip) => {
    const g = ffmpegColorChain(colorOf(c), c.color?.lut ? opts.resolveLutPath?.(c) : undefined);
    return g ? `,${g}` : '';
  };
  // 主轨变换：黑底 + overlay 表达式（crop/pad 的 in_w 是配置时初值，逐帧缩放时不可用，实测）
  const emitMainSegment = (c: Clip, srcChain: string, label: string, dur: number) => {
    if (transformIsIdentity(c, 'main')) { fc.push(`${srcChain}${gradeChain(c)}[${label}]`); return; }
    const sc = keyframeExpr(c, 'scale', 'n', 'main');
    const x = keyframeExpr(c, 'x', 'n', 'main');
    const y = keyframeExpr(c, 'y', 'n', 'main');
    const op = keyframeExpr(c, 'opacity', 'n', 'main');
    const opVals = hasKeyframes(c) ? c.keyframes!.map((k) => k.opacity) : [c.transform?.opacity ?? 1];
    const alpha = opVals.every((v) => v === opVals[0])
      ? (opVals[0] < 1 ? `,format=yuva420p,colorchannelmixer=aa=${f3(opVals[0])}` : '')
      : `,format=yuva420p,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${op.replace(/\bn\b/g, 'N')})'`;
    // geq 锁配置时尺寸，必须在逐帧 scale 之前；overlay_w 同理是初值，坐标用缩放表达式算
    fc.push(`${srcChain}${gradeChain(c)}${alpha},scale=w='2*round(${W}*(${sc})/2)':h='2*round(${H}*(${sc})/2)':eval=frame[${label}sc]`);
    fc.push(`color=c=black:s=${W}x${H}:r=${fps}:d=${f3(dur)},format=yuv420p[${label}bg]`);
    const scT = keyframeExpr(c, 'scale', `(t*${fps})`, 'main');
    fc.push(`[${label}bg][${label}sc]overlay=x='(${W}-${W}*(${scT}))/2+(${x.replace(/\bn\b/g, '(t*' + fps + ')')})*${W}':y='(${H}-${H}*(${scT}))/2+(${y.replace(/\bn\b/g, '(t*' + fps + ')')})*${H}':eof_action=pass,trim=duration=${f3(dur)},fps=${fps},format=yuv420p[${label}]`);
  };

  // 主视频轨：顺序拼接（空档补黑场），转场用 xfade
  const segLabels: string[] = []; const segDurs: number[] = []; const segTrans: (Clip['transitionIn'])[] = [];
  let cursor = 0;
  const pushGap = (frames: number) => {
    if (frames <= 0) return;
    const l = `v${segLabels.length}`;
    fc.push(`color=c=black:s=${W}x${H}:r=${fps}:d=${f3(frames / fps)},format=yuv420p[${l}]`);
    segLabels.push(l); segDurs.push(frames / fps); segTrans.push(null);
  };
  for (const c of main) {
    pushGap(c.startFrame - cursor);
    const l = `v${segLabels.length}`; const dur = c.durationFrames / fps;
    if (!c.assetId) { pushGap(c.durationFrames); }
    else if (c.freeze) {
      emitMainSegment(c, `[${inputFor(c.assetId)}:v]trim=start=${f3(c.sourceInFrame / fps)}:duration=${f3(1 / fps)},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${f3(dur)},trim=duration=${f3(dur)},${fit}`, l, dur);
      segLabels.push(l); segDurs.push(dur); segTrans.push(c.transitionIn ?? null);
    } else {
      const srcDur = (c.durationFrames * c.speed) / fps;
      emitMainSegment(c, `[${inputFor(c.assetId)}:v]trim=start=${f3(c.sourceInFrame / fps)}:duration=${f3(srcDur)},setpts=(PTS-STARTPTS)/${f3(c.speed)}${c.reverse ? ',reverse' : ''},trim=duration=${f3(dur)},${fit}`, l, dur);
      segLabels.push(l); segDurs.push(dur); segTrans.push(c.transitionIn ?? null);
    }
    cursor = c.startFrame + c.durationFrames;
  }
  pushGap(totalFrames - cursor);
  if (!segLabels.length) pushGap(totalFrames);
  let vLabel = segLabels[0]; let accDur = segDurs[0];
  for (let i = 1; i < segLabels.length; i++) {
    const out = `vx${i}`; const tr = segTrans[i];
    if (tr && tr.durationFrames > 0) {
      const td = Math.min(tr.durationFrames / fps, segDurs[i], accDur);
      const type = tr.type === 'black' ? 'fadeblack' : tr.type === 'dissolve' ? 'dissolve' : 'fade';
      fc.push(`[${vLabel}][${segLabels[i]}]xfade=transition=${type}:duration=${f3(td)}:offset=${f3(accDur - td)}[${out}]`);
      accDur = accDur + segDurs[i] - td;
    } else {
      fc.push(`[${vLabel}][${segLabels[i]}]concat=n=2:v=1:a=0[${out}]`);
      accDur += segDurs[i];
    }
    vLabel = out;
  }
  // 叠加轨
  overlay.forEach((c, i) => {
    if (!c.assetId) return;
    const start = c.startFrame / fps, dur = c.durationFrames / fps;
    const sc = keyframeExpr(c, 'scale', 'n', 'overlay');
    const op = keyframeExpr(c, 'opacity', 'n', 'overlay');
    const localFrame = `(t-${f3(start)})*${fps}`;
    const xE = keyframeExpr(c, 'x', localFrame, 'overlay');
    const yE = keyframeExpr(c, 'y', localFrame, 'overlay');
    const opVals = hasKeyframes(c) ? c.keyframes!.map((k) => k.opacity) : [c.transform?.opacity ?? 1];
    const alpha = opVals.every((v) => v === opVals[0])
      ? `colorchannelmixer=aa=${f3(opVals[0])}`
      : `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${op.replace(/\bn\b/g, 'N')})'`;
    fc.push(`[${inputFor(c.assetId)}:v]trim=start=${f3(c.sourceInFrame / fps)}:duration=${f3(dur * c.speed)},setpts=(PTS-STARTPTS)/${f3(c.speed)},fps=${fps}${gradeChain(c)},format=yuva420p,${alpha},scale=w='2*round(${W}*(${sc})/2)':h='2*round(${W}*(${sc})*in_h/in_w/2)':eval=frame,setpts=PTS+${f3(start)}/TB[ov${i}]`);
    fc.push(`[${vLabel}][ov${i}]overlay=x='${W}*(${xE})':y='${H}*(${yE})':enable='between(t,${f3(start)},${f3(start + dur)})':eof_action=pass[vov${i}]`);
    vLabel = `vov${i}`;
  });
  // 字幕轨（drawtext，参数与预览共用 subtitleStyle 数值）
  const st = p.subtitleStyle; const fontScale = H / 1280;
  subs.forEach((c, i) => {
    const start = c.startFrame / fps, end = (c.startFrame + c.durationFrames) / fps;
    const font = opts.fontFile ? `fontfile='${opts.fontFile.replace(/\\/g, '/').replace(/:/g, '\\:')}':` : '';
    const tpl = TEXT_TEMPLATES[c.textStyle?.template ?? 'subtitle'];
    const fs = Math.round(st.fontSize * fontScale * tpl.fontScale);
    const xExpr = tpl.xRatio === 0.5 ? '(w-text_w)/2' : tpl.xRatio > 0.5 ? `w-text_w-${Math.round(24 * fontScale)}` : `${Math.round(24 * fontScale)}`;
    const yExpr = c.textStyle && c.textStyle.template !== 'subtitle'
      ? `${Math.round(H * tpl.yRatio)}-text_h/2`
      : `h-${Math.round(st.bottomMargin * fontScale)}-text_h`;
    const box = tpl.box ? `:box=1:boxcolor=black@0.45:boxborderw=${Math.max(4, Math.round(10 * fontScale))}` : '';
    fc.push(`[${vLabel}]drawtext=${font}text='${escapeDrawtext(c.text!)}':fontsize=${fs}:fontcolor=${c.textStyle ? tpl.color : st.color}:borderw=${Math.max(1, Math.round(st.outline * fontScale))}:bordercolor=black${box}:x=${xExpr}:y=${yExpr}:enable='between(t,${f3(start)},${f3(end)})'[vsub${i}]`);
    vLabel = `vsub${i}`;
  });

  // 音频：主轨原声 + 配音 + BGM，adelay 对位后 amix
  const audioSeg = (c: Clip, label: string): string | null => {
    if (!c.assetId || !assetOf(c)?.hasAudio) return null;
    const start = c.startFrame / fps, dur = c.durationFrames / fps;
    const chain = [`atrim=start=${f3(c.sourceInFrame / fps)}:duration=${f3(dur * c.speed)}`, 'asetpts=PTS-STARTPTS'];
    if (c.speed !== 1) chain.push(atempoChain(c.speed));
    if (c.reverse) chain.push('areverse');
    chain.push(`atrim=duration=${f3(dur)}`, 'aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo');
    if (c.volumeDb) chain.push(`volume=${f3(c.volumeDb)}dB`);
    if (c.fadeInFrames) chain.push(`afade=t=in:st=0:d=${f3(c.fadeInFrames / fps)}`);
    if (c.fadeOutFrames) chain.push(`afade=t=out:st=${f3(Math.max(0, dur - c.fadeOutFrames / fps))}:d=${f3(c.fadeOutFrames / fps)}`);
    chain.push(`adelay=${Math.round(start * 1000)}:all=1`);
    fc.push(`[${inputFor(c.assetId)}:a]${chain.join(',')}[${label}]`);
    return label;
  };
  const mixBus = (clips: Clip[], prefix: string): string | null => {
    const labels = clips.map((c, i) => audioSeg(c, `${prefix}${i}`)).filter(Boolean) as string[];
    if (!labels.length) return null;
    if (labels.length === 1) return labels[0];
    fc.push(`${labels.map((l) => `[${l}]`).join('')}amix=inputs=${labels.length}:duration=longest:normalize=0[${prefix}bus]`);
    return `${prefix}bus`;
  };
  const mainBus = mixBus(mainAudio, 'am');
  const voiceBus = mixBus(voice, 'av');
  let bgmBus = mixBus(bgm, 'ab');
  if (bgmBus && voiceBus && opts.duckBgm !== false) {
    fc.push(`[${voiceBus}]asplit=2[avmain][avside]`);
    fc.push(`[${bgmBus}][avside]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=300[abduck]`);
    bgmBus = 'abduck';
    const buses = [mainBus, 'avmain', bgmBus].filter(Boolean) as string[];
    fc.push(`${buses.map((l) => `[${l}]`).join('')}amix=inputs=${buses.length}:duration=longest:normalize=0[amix]`);
  } else {
    const buses = [mainBus, voiceBus, bgmBus].filter(Boolean) as string[];
    if (buses.length > 1) fc.push(`${buses.map((l) => `[${l}]`).join('')}amix=inputs=${buses.length}:duration=longest:normalize=0[amix]`);
    else if (buses.length === 1) fc.push(`[${buses[0]}]anull[amix]`);
    else fc.push(`anullsrc=channel_layout=stereo:sample_rate=48000[amix]`);
  }
  let aLabel = 'amix';
  fc.push(`[${aLabel}]atrim=duration=${f3(totalFrames / fps)},asetpts=PTS-STARTPTS[atrim]`);
  aLabel = 'atrim';
  if (opts.loudnessTargetLufs != null) {
    fc.push(`[${aLabel}]loudnorm=I=${opts.loudnessTargetLufs}:TP=-1.5:LRA=11[aloud]`);
    aLabel = 'aloud';
  }

  const quality = opts.quality ?? 'douyin';
  const enc = opts.encoder === 'nvenc'
    ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', quality === 'master' ? '18' : quality === 'draft' ? '28' : '21', '-b:v', '0']
    : ['-c:v', 'libx264', '-preset', quality === 'master' ? 'slow' : 'medium', '-crf', quality === 'master' ? '18' : quality === 'draft' ? '28' : '20'];
  const filterComplex = fc.join(';\n');
  const args = ['-hide_banner', '-y',
    ...inputs.flatMap((i) => ['-i', i]),
    '-filter_complex', filterComplex,
    '-map', `[${vLabel}]`, '-map', `[${aLabel}]`,
    ...enc, '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', '-t', f3(totalFrames / fps), opts.outputPath];
  return { args, durationFrames: totalFrames, durationSec: totalFrames / fps, filterComplex };
}
