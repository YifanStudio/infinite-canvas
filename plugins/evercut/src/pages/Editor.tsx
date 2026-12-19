// EverCut 剪辑台页面：复用 evercut/src/renderer/src/App.tsx 的界面与交互，
// 适配插件环境——无 window.evercut，素材走 File/objectURL 与画布节点 media.read，
// 工程走 ctx.projectData（无项目作用域时回退 ctx.storage），导出改为下载 .evercut 工程文件。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    Captions, Download, FolderOpen, Link2, Pause, Play, Plus, Redo2, RefreshCw, Save, Scissors,
    Shield, Trash2, Undo2, Upload, Volume2, VolumeX, Eye, EyeOff,
} from "lucide-react";
import type { PluginPage, PluginPageProps } from "@infinite-canvas/plugin-sdk";
import type { Asset, Clip, Project, ProbedInfo } from "../core/model";
import { createProject, importManifest, projectDurationFrames, uid, validateProject } from "../core/model";
import { appendClip, deleteClip, moveClip, splitClip, trimClip } from "../core/timeline";
import { PENDING_NODES_KEY, PROJECT_AUTOSAVE_KEY, TIMELINE_DOMAIN, pendingFromNode, type PendingNode } from "../lib/pending-nodes";

const fmtTime = (frames: number, fps: number) => {
    const s = frames / fps;
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}.${String(Math.floor((s % 1) * fps)).padStart(2, "0")}`;
};
const TRACK_COLORS: Record<string, string> = { overlay: "#3E6B6B", subtitle: "#8A6420", main: "#3E5A80", voice: "#3F6B4F", bgm: "#5B4A72" };
const MEDIA_ACCEPT = "video/*,audio/*,image/*";
/** 画幅预设：竖版抖音 / 横屏 / 方图 / 4:5。切换只改 settings.width/height，随工程文件带走。 */
const SIZE_PRESETS = [
    { label: "9:16 竖版 720×1280", width: 720, height: 1280 },
    { label: "9:16 竖版 1080×1920", width: 1080, height: 1920 },
    { label: "16:9 横屏 1920×1080", width: 1920, height: 1080 },
    { label: "16:9 横屏 1280×720", width: 1280, height: 720 },
    { label: "1:1 方图 1080×1080", width: 1080, height: 1080 },
    { label: "4:5 竖版 1080×1350", width: 1080, height: 1350 },
];
const ratioLabel = (w: number, h: number) => {
    let a = w; let b = h;
    while (b) { const t = a % b; a = b; b = t; }
    return `${w / a}:${h / a}`;
};

function kindOf(file: File): Asset["kind"] | null {
    if (file.type.startsWith("video/")) return "video";
    if (file.type.startsWith("audio/")) return "audio";
    if (file.type.startsWith("image/")) return "image";
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (["mp4", "mov", "webm", "mkv", "m4v"].includes(ext)) return "video";
    if (["mp3", "wav", "m4a", "aac", "ogg", "flac"].includes(ext)) return "audio";
    if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) return "image";
    return null;
}

/** 用浏览器媒体元素探测时长/宽高。hasAudio 浏览器无可靠探测口（audioTracks 非标准），
 *  视频默认 true、图片 false；独立版导出时以 ffprobe 结果为准。 */
function probeUrl(url: string, kind: Asset["kind"]): Promise<ProbedInfo> {
    return new Promise((resolve) => {
        const fallback: ProbedInfo = { kind, durationSec: 5, hasAudio: kind !== "image" };
        const timer = setTimeout(() => resolve(fallback), 8000);
        const done = (info: ProbedInfo) => { clearTimeout(timer); resolve(info); };
        if (kind === "image") {
            const img = new Image();
            img.onload = () => done({ kind, durationSec: 5, width: img.naturalWidth, height: img.naturalHeight, hasAudio: false });
            img.onerror = () => done(fallback);
            img.src = url;
            return;
        }
        const el = document.createElement(kind === "video" ? "video" : "audio");
        el.preload = "metadata";
        el.onloadedmetadata = () => {
            const v = el as HTMLVideoElement;
            done({
                kind,
                durationSec: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 5,
                width: kind === "video" ? v.videoWidth || undefined : undefined,
                height: kind === "video" ? v.videoHeight || undefined : undefined,
                hasAudio: true,
            });
        };
        el.onerror = () => done(fallback);
        el.src = url;
    });
}

function downloadJson(project: Project) {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name || "evercut"}.evercut`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function Editor({ ctx }: PluginPageProps) {
    const [project, setProject] = useState<Project>(() => createProject("未命名工程"));
    const [loaded, setLoaded] = useState(false);
    const [selected, setSelected] = useState<string | null>(null);
    const [playhead, setPlayhead] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [pxPerFrame, setPxPerFrame] = useState(3);
    const [safeArea, setSafeArea] = useState(true);
    const [exportOpen, setExportOpen] = useState(false);
    const [notice, setNotice] = useState("");
    useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 3500); return () => clearTimeout(t); }, [notice]);
    const [canvasNodes, setCanvasNodes] = useState<PendingNode[]>([]);
    const [canvasHint, setCanvasHint] = useState("");
    // assetId -> objectURL 运行时映射，不进工程 JSON。本地导入的媒体本体存宿主 ctx.files
// （插件私有 Blob 存储，键 media:<assetId>），页面卸载/刷新后自动恢复；画布素材按 source 恢复。
    const [urls, setUrls] = useState<Record<string, string>>({});
    const urlsRef = useRef<Record<string, string>>({});
    const projectRef = useRef(project);
    projectRef.current = project;
    const projectDataOkRef = useRef<boolean | null>(null);
    const undoStack = useRef<Project[]>([]);
    const redoStack = useRef<Project[]>([]);
    const videoRef = useRef<HTMLVideoElement>(null);
    const importInputRef = useRef<HTMLInputElement>(null);
    const relinkInputRef = useRef<HTMLInputElement>(null);
    const projectInputRef = useRef<HTMLInputElement>(null);
    const relinkTargetRef = useRef<string | null>(null);
    const dragRef = useRef<{ clipId: string; mode: "move" | "in" | "out"; startX: number; orig: Project } | null>(null);
    const fps = project.settings.fps;
    const total = projectDurationFrames(project);
    const selClip = project.clips.find((c) => c.id === selected) ?? null;
    const selAsset = selClip?.assetId ? project.assets.find((a) => a.id === selClip.assetId) : null;

    const setAssetUrl = useCallback((assetId: string, url: string) => {
        const old = urlsRef.current[assetId];
        if (old && old !== url) URL.revokeObjectURL(old);
        urlsRef.current = { ...urlsRef.current, [assetId]: url };
        setUrls(urlsRef.current);
    }, []);
    useEffect(() => () => { Object.values(urlsRef.current).forEach((u) => URL.revokeObjectURL(u)); }, []);

    const commit = useCallback((next: Project) => {
        undoStack.current.push(projectRef.current);
        if (undoStack.current.length > 80) undoStack.current.shift();
        redoStack.current = [];
        setProject({ ...next, updatedAt: new Date().toISOString() });
    }, []);
    const patchClips = useCallback((clips: Clip[]) => commit({ ...projectRef.current, clips }), [commit]);
    const patchClip = useCallback((id: string, patch: Partial<Clip>) =>
        patchClips(projectRef.current.clips.map((c) => (c.id === id ? { ...c, ...patch } : c))), [patchClips]);
    const undo = () => { const prev = undoStack.current.pop(); if (!prev) return; redoStack.current.push(projectRef.current); setProject(prev); };
    const redo = () => { const next = redoStack.current.pop(); if (!next) return; undoStack.current.push(projectRef.current); setProject(next); };

    // ---- 工程保存：优先 projectData（随画布项目），无项目作用域抛错则回退 storage ----
    const persist = useCallback(async (p: Project, explicit: boolean) => {
        await ctx.storage.set(PROJECT_AUTOSAVE_KEY, p).catch(() => {});
        if (projectDataOkRef.current !== false) {
            try {
                await ctx.projectData.save(TIMELINE_DOMAIN, p, [], []);
                projectDataOkRef.current = true;
                if (explicit) setNotice("已保存（随画布项目）");
                return;
            } catch {
                projectDataOkRef.current = false;
            }
        }
        if (explicit) setNotice("已保存到插件存储（当前页面无画布项目作用域；导出 .evercut 可带走工程）");
    }, [ctx]);

    useEffect(() => {
        if (!loaded) return;
        const timer = setTimeout(() => void persist(project, false), 800);
        return () => clearTimeout(timer);
    }, [project, loaded, persist]);

    // ---- 画布节点加入：media.read 读 Blob 转 objectURL，asset.source 记节点引用 ----
    const addCanvasItems = useCallback(async (items: PendingNode[], base: Project): Promise<{ project: Project; added: number; failed: string[] }> => {
        let next: Project = { ...base, assets: [...base.assets], clips: [...base.clips] };
        let added = 0;
        const failed: string[] = [];
        for (const item of items) {
            try {
                let asset = next.assets.find((a) => a.source?.nodeId === item.nodeId);
                if (!asset || !urlsRef.current[asset.id]) {
                    const blob = await ctx.media.read(item.storageKey, item.url, ctx.signal);
                    const url = URL.createObjectURL(blob);
                    if (!asset) {
                        const info = item.durationMs
                            ? { durationSec: item.durationMs / 1000, width: item.width, height: item.height }
                            : await probeUrl(url, "video");
                        asset = {
                            id: uid("asset"), name: item.title,
                            path: item.storageKey ?? item.url ?? item.title,
                            kind: "video", width: info.width, height: info.height, hasAudio: true,
                            durationFrames: Math.max(1, Math.round(info.durationSec * next.settings.fps)),
                            source: {
                                projectId: item.projectId ?? ctx.scope.projectId ?? "canvas",
                                nodeId: item.nodeId,
                                storageKey: item.storageKey ?? "",
                            },
                        };
                        next = { ...next, assets: [...next.assets, asset] };
                    }
                    setAssetUrl(asset.id, url);
                }
                const clip = appendClip(next, asset.id, "track_main", Math.min(asset.durationFrames, 5 * next.settings.fps));
                next = { ...next, clips: [...next.clips, clip] };
                added += 1;
            } catch {
                failed.push(item.title);
            }
        }
        return { project: next, added, failed };
    }, [ctx, setAssetUrl]);

    /** 工程重开/切回页面后恢复素材预览：本地素材读 ctx.files 本体，画布素材按 storageKey。 */
    const restoreSourceUrls = useCallback(async (p: Project) => {
        for (const asset of p.assets) {
            if (urlsRef.current[asset.id]) continue;
            try {
                const local = await ctx.files.read(`media:${asset.id}`).catch(() => null);
                if (local) { setAssetUrl(asset.id, URL.createObjectURL(local)); continue; }
                if (!asset.source?.storageKey) continue;
                const blob = await ctx.media.read(asset.source.storageKey, undefined, ctx.signal);
                setAssetUrl(asset.id, URL.createObjectURL(blob));
            } catch { /* 本体不在/节点已删：留「需重新关联」 */ }
        }
    }, [ctx, setAssetUrl]);

    /** 把本地文件本体存进宿主插件存储；失败返回文件名，由调用方明确提示，不静默丢。 */
    const persistMedia = useCallback(async (assetId: string, file: File): Promise<boolean> => {
        try { await ctx.files.write(`media:${assetId}`, file); return true; }
        catch { return false; }
    }, [ctx]);

    const refreshCanvasNodes = useCallback(() => {
        try {
            const canvas = ctx.canvas();
            const nodes = canvas.getNodes()
                .map((n) => pendingFromNode(n, canvas.projectId))
                .filter((n): n is PendingNode => n !== null);
            setCanvasNodes(nodes);
            setCanvasHint(nodes.length ? "" : "当前画布没有带媒体的视频节点。");
        } catch {
            // 页面作用域通常不绑定画布项目，ctx.canvas() 会抛错；
            // 节点加入的主链路是画布里点「加入 EverCut 时间线」走待加入队列。
            setCanvasNodes([]);
            setCanvasHint("此页面未绑定画布项目：在画布里选中视频节点，点工具条/右键「加入 EverCut 时间线」，再回来即自动上轨。");
        }
    }, [ctx]);

    // ---- 初始化：读工程（projectData 优先，回退 storage）→ 恢复素材 → 消费待加入队列 ----
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            let initial: Project | null = null;
            try {
                const snapshot = await ctx.projectData.read<Project>(TIMELINE_DOMAIN);
                projectDataOkRef.current = true;
                if (snapshot?.value?.schemaVersion === 1) initial = snapshot.value;
            } catch {
                projectDataOkRef.current = false;
            }
            if (!initial) {
                const saved = await ctx.storage.get<Project>(PROJECT_AUTOSAVE_KEY).catch(() => null);
                if (saved?.schemaVersion === 1) initial = saved;
            }
            if (cancelled) return;
            let current = initial ?? createProject("未命名工程");
            setProject(current);
            setLoaded(true);
            refreshCanvasNodes();
            await restoreSourceUrls(current);
            const queue = (await ctx.storage.get<PendingNode[]>(PENDING_NODES_KEY).catch(() => null)) ?? [];
            if (queue.length && !cancelled) {
                await ctx.storage.remove(PENDING_NODES_KEY).catch(() => {});
                const result = await addCanvasItems(queue, current);
                current = result.project;
                if (!cancelled) {
                    setProject({ ...current, updatedAt: new Date().toISOString() });
                    setNotice(result.failed.length
                        ? `已加入 ${result.added} 个画布节点；${result.failed.length} 个读取失败（${result.failed.join("、")}）`
                        : `已加入 ${result.added} 个画布节点到主视频轨`);
                }
            }
        })();
        return () => { cancelled = true; };
        // 只在挂载时跑一次；ctx 为宿主注入的稳定上下文。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ---- 预览：主轨当前片段驱动 video 元素 ----
    const mainClip = useMemo(() => project.clips
        .filter((c) => c.trackId === "track_main" && playhead >= c.startFrame && playhead < c.startFrame + c.durationFrames)
        .sort((a, b) => b.startFrame - a.startFrame)[0] ?? null, [project.clips, playhead]);
    const mainAsset = mainClip?.assetId ? project.assets.find((a) => a.id === mainClip.assetId) : null;
    const mainUrl = mainAsset ? urls[mainAsset.id] : undefined;
    const mainTrack = project.tracks.find((t) => t.id === "track_main");
    const activeSub = project.clips.find((c) => c.trackId === "track_subtitle" && playhead >= c.startFrame && playhead < c.startFrame + c.durationFrames);
    useEffect(() => {
        const v = videoRef.current;
        if (!v || !mainClip || !mainUrl || mainAsset?.kind === "image") return;
        if (v.dataset.src !== mainUrl) { v.dataset.src = mainUrl; v.src = mainUrl; }
        const target = (mainClip.sourceInFrame + (playhead - mainClip.startFrame) * mainClip.speed) / fps;
        if (Math.abs(v.currentTime - target) > 0.25) v.currentTime = target;
        v.playbackRate = mainClip.speed;
        v.muted = !!mainTrack?.muted;
        v.volume = Math.min(1, Math.max(0, Math.pow(10, mainClip.volumeDb / 20)));
        if (playing && v.paused) v.play().catch(() => {});
        if (!playing && !v.paused) v.pause();
    }, [mainClip, mainAsset, mainUrl, mainTrack, playhead, playing, fps]);
    useEffect(() => {
        if (!playing) return;
        let raf = 0; let last = performance.now();
        const tick = (now: number) => {
            const dt = (now - last) / 1000; last = now;
            setPlayhead((ph) => { const next = ph + dt * fps; if (next >= total) { setPlaying(false); return total; } return next; });
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [playing, fps, total]);

    // ---- 本地素材导入：File + objectURL + 浏览器探测，走核心 importManifest 通道 ----
    const importFiles = async (files: File[]) => {
        const usable = files.map((file) => ({ file, kind: kindOf(file) })).filter((x): x is { file: File; kind: Asset["kind"] } => x.kind !== null);
        if (!usable.length) { setNotice("没有可导入的视频/音频/图片文件"); return; }
        const probed = await Promise.all(usable.map(async ({ file, kind }) => {
            const url = URL.createObjectURL(file);
            return { file, url, info: await probeUrl(url, kind) };
        }));
        const next: Project = { ...projectRef.current, assets: [...projectRef.current.assets] };
        const byName = new Map(probed.map((p) => [p.file.name, p]));
        const added = importManifest(next, probed.map((p) => ({ path: p.file.name })),
            (item) => byName.get(item.path)!.info);
        added.forEach((asset, i) => setAssetUrl(asset.id, probed[i].url));
        commit(next);
        const failed: string[] = [];
        for (let i = 0; i < added.length; i++) {
            if (!(await persistMedia(added[i].id, probed[i].file))) failed.push(added[i].name);
        }
        setNotice(failed.length
            ? `已导入 ${added.length} 个素材；${failed.length} 个保存失败（存储空间不足？），切页后需重新关联：${failed.join("、")}`
            : `已导入 ${added.length} 个素材`);
    };

    /** 重新关联：按文件名批量匹配失效素材；指定 target 时只关联那一个。 */
    const relinkFiles = async (files: File[]) => {
        const targetId = relinkTargetRef.current;
        relinkTargetRef.current = null;
        let matched = 0;
        const failed: string[] = [];
        for (const file of files) {
            const asset = targetId
                ? projectRef.current.assets.find((a) => a.id === targetId)
                : projectRef.current.assets.find((a) => !urlsRef.current[a.id] && (a.name === file.name || a.path.split(/[\\/]/).pop() === file.name));
            if (asset) {
                setAssetUrl(asset.id, URL.createObjectURL(file)); matched += 1;
                if (!(await persistMedia(asset.id, file))) failed.push(asset.name);
            }
            if (targetId) break;
        }
        setNotice(failed.length
            ? `已重新关联 ${matched} 个素材；${failed.length} 个保存失败（存储空间不足？）：${failed.join("、")}`
            : matched ? `已重新关联 ${matched} 个素材` : "没有匹配到需重新关联的素材（按文件名匹配）");
    };

    const importProjectFile = async (file: File) => {
        try {
            const parsed = JSON.parse(await file.text()) as Project;
            if (parsed.schemaVersion !== 1) throw new Error("schemaVersion 不支持");
            const errs = validateProject(parsed);
            if (errs.length) throw new Error(errs[0]);
            // 清理旧工程本地素材本体，避免插件存储留垃圾（新工程同 id 的保留）。
            for (const old of projectRef.current.assets) {
                if (!old.source && !parsed.assets.some((a) => a.id === old.id)) {
                    void ctx.files.remove(`media:${old.id}`).catch(() => {});
                }
            }
            Object.values(urlsRef.current).forEach((u) => URL.revokeObjectURL(u));
            urlsRef.current = {}; setUrls({});
            undoStack.current = []; redoStack.current = [];
            setProject(parsed); setPlayhead(0); setSelected(null);
            await restoreSourceUrls(parsed);
            setNotice("工程已导入；本机存过的素材自动恢复，其余点「重新关联」按文件名批量恢复");
        } catch (err) {
            setNotice(`导入失败：${err instanceof Error ? err.message : "不是有效的 .evercut 工程文件"}`);
        }
    };

    const addToTimeline = (asset: Asset) => {
        const trackId = asset.kind === "audio" ? "track_bgm" : "track_main";
        const clip = appendClip(projectRef.current, asset.id, trackId, Math.min(asset.durationFrames, 5 * fps));
        patchClips([...projectRef.current.clips, clip]);
        setSelected(clip.id);
    };
    const addCanvasNode = async (item: PendingNode) => {
        const result = await addCanvasItems([item], projectRef.current);
        if (result.added) commit(result.project);
        setNotice(result.added ? `已加入「${item.title}」到主视频轨` : `加入失败：读不到节点媒体（${item.title}）`);
    };
    const addSubtitle = () => {
        const clip: Clip = { id: uid("clip"), assetId: null, trackId: "track_subtitle", startFrame: Math.round(playhead), durationFrames: 2 * fps, sourceInFrame: 0, speed: 1, volumeDb: 0, fadeInFrames: 0, fadeOutFrames: 0, text: "字幕文字" };
        patchClips([...projectRef.current.clips, clip]);
        setSelected(clip.id);
    };
    const doSplit = () => { if (selected) patchClips(splitClip(projectRef.current, selected, Math.round(playhead))); };
    const doDelete = (ripple: boolean) => { if (selected) { patchClips(deleteClip(projectRef.current, selected, ripple)); setSelected(null); } };

    // 键盘只挂在编辑器根节点：焦点/事件在根内才生效，不劫持宿主快捷键。
    const onKeyDown = (e: React.KeyboardEvent) => {
        const target = e.target as HTMLElement;
        if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void persist(projectRef.current, true); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
        else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) { e.preventDefault(); redo(); }
        else if (e.code === "Space") { e.preventDefault(); setPlaying((p) => !p); }
        else if (e.key === "s" || e.key === "S") doSplit();
        else if (e.key === "Delete" || e.key === "Backspace") doDelete(e.shiftKey);
    };

    const onClipPointer = (e: React.PointerEvent, clip: Clip, mode: "move" | "in" | "out") => {
        e.stopPropagation(); setSelected(clip.id);
        dragRef.current = { clipId: clip.id, mode, startX: e.clientX, orig: projectRef.current };
        const move = (ev: PointerEvent) => {
            const d = dragRef.current; if (!d) return;
            const delta = Math.round((ev.clientX - d.startX) / pxPerFrame);
            const origClip = d.orig.clips.find((c) => c.id === d.clipId)!;
            const clips = d.mode === "move"
                ? moveClip(d.orig, d.clipId, origClip.startFrame + delta)
                : trimClip(d.orig, d.clipId, d.mode, delta);
            setProject({ ...d.orig, clips });
        };
        const up = () => {
            window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
            if (dragRef.current) { undoStack.current.push(dragRef.current.orig); dragRef.current = null; }
        };
        window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    };

    /** 播放头 scrub：标尺/手柄按下拖动，预览实时跟随；originX 为时间线 0 帧的屏幕 x。 */
    const startScrub = (e: React.PointerEvent, originX: number) => {
        e.preventDefault();
        const wasPlaying = playing;
        setPlaying(false);
        const apply = (clientX: number) => setPlayhead(Math.max(0, Math.min(total, (clientX - originX) / pxPerFrame)));
        apply(e.clientX);
        const move = (ev: PointerEvent) => apply(ev.clientX);
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            if (wasPlaying) setPlaying(true);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    };

    const timelineWidth = Math.max(900, (total + fps * 5) * pxPerFrame);
    const missingCount = project.assets.filter((a) => !urls[a.id]).length;
    return (
        <div className="evercut-root" tabIndex={0} onKeyDown={onKeyDown}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); void importFiles([...e.dataTransfer.files]); }}>
            <input ref={importInputRef} className="evercut-hidden-input" type="file" multiple accept={MEDIA_ACCEPT}
                onChange={(e) => { void importFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <input ref={relinkInputRef} className="evercut-hidden-input" type="file" multiple accept={MEDIA_ACCEPT}
                onChange={(e) => { void relinkFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <input ref={projectInputRef} className="evercut-hidden-input" type="file" accept=".evercut,.json,application/json"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importProjectFile(f); e.target.value = ""; }} />
            <header className="evercut-topbar">
                <div className="evercut-brand">Ever<span>Cut</span></div>
                <div className="evercut-crumb">剪辑台 / <input className="evercut-proj-name" value={project.name}
                    onChange={(e) => setProject({ ...project, name: e.target.value })} /></div>
                <span className="evercut-badge">{ratioLabel(project.settings.width, project.settings.height)} · {project.settings.width}×{project.settings.height} · {fps}fps</span>
                <select title="画幅预设" value={`${project.settings.width}x${project.settings.height}`}
                    onChange={(e) => {
                        const preset = SIZE_PRESETS.find((p) => `${p.width}x${p.height}` === e.target.value);
                        if (preset) commit({ ...project, settings: { ...project.settings, width: preset.width, height: preset.height } });
                    }}>
                    {!SIZE_PRESETS.some((p) => p.width === project.settings.width && p.height === project.settings.height) &&
                        <option value={`${project.settings.width}x${project.settings.height}`}>自定义 {project.settings.width}×{project.settings.height}</option>}
                    {SIZE_PRESETS.map((p) => <option key={p.label} value={`${p.width}x${p.height}`}>{p.label}</option>)}
                </select>
                <div className="evercut-spacer" />
                <button title="撤销 Ctrl+Z" onClick={undo}><Undo2 size={16} /></button>
                <button title="重做 Ctrl+Y" onClick={redo}><Redo2 size={16} /></button>
                <button onClick={() => projectInputRef.current?.click()}><FolderOpen size={16} /> 导入工程</button>
                <button onClick={() => void persist(project, true)}><Save size={16} /> 保存</button>
                <button className="evercut-primary" onClick={() => setExportOpen(true)}><Download size={16} /> 导出</button>
            </header>

            <div className="evercut-workbench">
                <aside className="evercut-panel evercut-assets">
                    <div className="evercut-panel-head">素材库 <span className="evercut-muted">拖放或导入</span></div>
                    <button className="evercut-wide" onClick={() => importInputRef.current?.click()}>
                        <Upload size={15} /> 导入素材
                    </button>
                    {missingCount > 0 && (
                        <button className="evercut-wide" onClick={() => { relinkTargetRef.current = null; relinkInputRef.current?.click(); }}>
                            <Link2 size={15} /> 重新关联素材（{missingCount} 个失效，按文件名匹配）
                        </button>
                    )}
                    <div className="evercut-panel-head">画布视频节点
                        <button title="刷新节点列表" onClick={refreshCanvasNodes}><RefreshCw size={13} /></button>
                    </div>
                    <div className="evercut-node-list">
                        {canvasNodes.map((node) => (
                            <div key={node.nodeId} className="evercut-node-row">
                                <span className="evercut-node-title" title={node.title}>{node.title}</span>
                                <button onClick={() => void addCanvasNode(node)}><Plus size={13} /> 加入</button>
                            </div>
                        ))}
                        {!canvasNodes.length && <div className="evercut-empty">{canvasHint || "点刷新读取当前画布的视频节点。"}</div>}
                    </div>
                    <div className="evercut-asset-grid">
                        {project.assets.map((a) => (
                            <div key={a.id} className="evercut-asset" title={a.source ? `画布节点 ${a.source.nodeId}` : a.path}>
                                {urls[a.id] && a.kind === "image"
                                    ? <img src={urls[a.id]} alt="" />
                                    : urls[a.id] && a.kind === "video"
                                        ? <video src={urls[a.id]} muted playsInline preload="metadata" style={{ width: "100%", aspectRatio: "9/12", objectFit: "cover", borderRadius: 6, background: "#000" }} />
                                        : <div className="evercut-asset-ph">{a.kind === "audio" ? <Volume2 size={20} /> : urls[a.id] ? a.name.slice(0, 2) : "需重新关联"}</div>}
                                <div className="evercut-asset-name">{a.name}</div>
                                <div className={`evercut-asset-meta${urls[a.id] ? "" : " evercut-warn"}`}>
                                    {(a.durationFrames / fps).toFixed(1)}s{a.source ? " · 画布节点" : ""}{urls[a.id] ? "" : " · 需重新关联"}
                                </div>
                                {urls[a.id]
                                    ? <button className="evercut-mini" onClick={() => addToTimeline(a)}><Plus size={13} /> 上轨</button>
                                    : <button className="evercut-mini" onClick={() => { relinkTargetRef.current = a.id; relinkInputRef.current?.click(); }}><Link2 size={13} /> 重新关联</button>}
                            </div>
                        ))}
                        {!project.assets.length && <div className="evercut-empty">还没有素材。导入或加入画布节点后开始剪。</div>}
                    </div>
                </aside>

                <section className="evercut-preview-wrap">
                    <div className="evercut-preview" style={{
                        aspectRatio: `${project.settings.width}/${project.settings.height}`,
                        // 以 640px 高为基准按画幅算宽并封顶容器宽：竖版窄高、横屏宽扁，预览随画幅自适应。
                        width: `min(100%, ${Math.round(640 * project.settings.width / project.settings.height)}px)`,
                    }}>
                        {mainAsset && mainUrl && mainAsset.kind === "image"
                            ? <img className="evercut-preview-img" src={mainUrl} alt="" />
                            : mainAsset && mainUrl
                                ? <video ref={videoRef} playsInline />
                                : <div className="evercut-preview-empty">{mainAsset ? "当前片段素材需重新关联" : "把素材加到主视频轨，这里预览"}</div>}
                        {/* 抖音安全区是竖版口径：横屏/方图隐藏，不套竖版框。 */}
                        {safeArea && project.settings.height > project.settings.width &&
                            <div className="evercut-safe-area"><span>抖音安全区</span></div>}
                        {activeSub?.text && <div className="evercut-subtitle-preview" style={{ fontSize: project.subtitleStyle.fontSize * 0.55 }}>{activeSub.text}</div>}
                    </div>
                    <div className="evercut-transport">
                        <button onClick={() => setPlaying((p) => !p)}>{playing ? <Pause size={17} /> : <Play size={17} />}</button>
                        <span className="evercut-timecode">{fmtTime(playhead, fps)} / {fmtTime(total, fps)}</span>
                        {project.settings.height > project.settings.width &&
                            <button className={safeArea ? "evercut-on" : ""} onClick={() => setSafeArea((s) => !s)} title="抖音安全区（竖版）"><Shield size={15} /></button>}
                        <button onClick={addSubtitle}><Captions size={15} /> 加字幕</button>
                        <button onClick={doSplit} title="分割 S"><Scissors size={15} /> 分割</button>
                        <button onClick={() => doDelete(false)} title="删除（Shift+Del 波纹删除）"><Trash2 size={15} /></button>
                    </div>
                </section>

                <aside className="evercut-panel evercut-props">
                    <div className="evercut-panel-head">属性{selAsset ? ` · ${selAsset.name}` : selClip ? " · 字幕" : ""}</div>
                    {!selClip && <div className="evercut-empty">选中时间线片段后在这里调参数。</div>}
                    {selClip && (
                        <div className="evercut-prop-list">
                            <label>开始 / 时长<span>{fmtTime(selClip.startFrame, fps)} · {(selClip.durationFrames / fps).toFixed(2)}s</span></label>
                            {selClip.trackId === "track_subtitle" && (
                                <label>字幕文字<textarea value={selClip.text ?? ""} onChange={(e) => patchClip(selClip.id, { text: e.target.value })} /></label>
                            )}
                            <label>变速 {selClip.speed.toFixed(2)}×
                                <input type="range" min={0.25} max={3} step={0.05} value={selClip.speed}
                                    onChange={(e) => patchClip(selClip.id, { speed: Number(e.target.value) })} /></label>
                            <label>音量 {selClip.volumeDb} dB
                                <input type="range" min={-30} max={12} step={1} value={selClip.volumeDb}
                                    onChange={(e) => patchClip(selClip.id, { volumeDb: Number(e.target.value) })} /></label>
                            <label>淡入 / 淡出（帧）
                                <span className="evercut-row">
                                    <input type="number" min={0} value={selClip.fadeInFrames} onChange={(e) => patchClip(selClip.id, { fadeInFrames: Number(e.target.value) })} />
                                    <input type="number" min={0} value={selClip.fadeOutFrames} onChange={(e) => patchClip(selClip.id, { fadeOutFrames: Number(e.target.value) })} />
                                </span></label>
                            <label>入场转场
                                <select value={selClip.transitionIn?.type ?? "none"}
                                    onChange={(e) => patchClip(selClip.id, { transitionIn: e.target.value === "none" ? null : { type: e.target.value as never, durationFrames: 12 } })}>
                                    <option value="none">无（硬切）</option><option value="fade">淡入淡出</option>
                                    <option value="dissolve">叠化</option><option value="black">黑场</option>
                                </select></label>
                            <label className="evercut-row-check"><input type="checkbox" checked={!!selClip.reverse} onChange={(e) => patchClip(selClip.id, { reverse: e.target.checked })} /> 倒放</label>
                            <label className="evercut-row-check"><input type="checkbox" checked={!!selClip.freeze} onChange={(e) => patchClip(selClip.id, { freeze: e.target.checked })} /> 冻结帧</label>
                            {selAsset?.source && <label>来源<span>画布节点 · {selAsset.source.nodeId}</span></label>}
                            <button onClick={() => { const c = { ...selClip, id: uid("clip"), startFrame: selClip.startFrame + selClip.durationFrames }; patchClips([...project.clips, c]); }}>复制片段</button>
                        </div>
                    )}
                    <div className="evercut-panel-head" style={{ marginTop: 16 }}>字幕样式</div>
                    <div className="evercut-prop-list">
                        <label>字号 {project.subtitleStyle.fontSize}
                            <input type="range" min={24} max={72} value={project.subtitleStyle.fontSize}
                                onChange={(e) => setProject({ ...project, subtitleStyle: { ...project.subtitleStyle, fontSize: Number(e.target.value) } })} /></label>
                        <label>距底 {project.subtitleStyle.bottomMargin}
                            <input type="range" min={60} max={420} value={project.subtitleStyle.bottomMargin}
                                onChange={(e) => setProject({ ...project, subtitleStyle: { ...project.subtitleStyle, bottomMargin: Number(e.target.value) } })} /></label>
                    </div>
                </aside>
            </div>

            <section className="evercut-timeline">
                <div className="evercut-timeline-tools">
                    <span>时间线</span>
                    <span className="evercut-muted">拖片段移动 · 拖边缘裁切 · S 分割 · 空格播放（先点一下编辑器）</span>
                    <div className="evercut-spacer" />
                    <label className="evercut-muted">缩放 <input type="range" min={0.6} max={10} step={0.2} value={pxPerFrame} onChange={(e) => setPxPerFrame(Number(e.target.value))} /></label>
                </div>
                <div className="evercut-timeline-scroll">
                    <div className="evercut-timeline-inner" style={{ width: timelineWidth + 92 }}>
                        <div className="evercut-ruler" onPointerDown={(e) => {
                            startScrub(e, (e.currentTarget as HTMLElement).getBoundingClientRect().left);
                        }}>
                            {Array.from({ length: Math.ceil(total / fps) + 6 }, (_, s) => (
                                <span key={s} style={{ left: s * fps * pxPerFrame }}>{s}s</span>
                            ))}
                        </div>
                        {project.tracks.map((track) => (
                            <div key={track.id} className="evercut-track-row">
                                <div className="evercut-track-head">
                                    <span>{track.name}</span>
                                    <button title={track.muted ? "取消静音" : "静音"} onClick={() => commit({ ...project, tracks: project.tracks.map((t) => t.id === track.id ? { ...t, muted: !t.muted } : t) })}>
                                        {track.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}</button>
                                    <button title={track.hidden ? "显示" : "隐藏"} onClick={() => commit({ ...project, tracks: project.tracks.map((t) => t.id === track.id ? { ...t, hidden: !t.hidden } : t) })}>
                                        {track.hidden ? <EyeOff size={13} /> : <Eye size={13} />}</button>
                                </div>
                                <div className="evercut-track-lane">
                                    {project.clips.filter((c) => c.trackId === track.id).map((clip) => {
                                        const asset = clip.assetId ? project.assets.find((a) => a.id === clip.assetId) : null;
                                        return (
                                            <div key={clip.id} className={`evercut-clip${selected === clip.id ? " evercut-selected" : ""}`}
                                                style={{ left: clip.startFrame * pxPerFrame, width: Math.max(14, clip.durationFrames * pxPerFrame), background: TRACK_COLORS[track.kind] }}
                                                onPointerDown={(e) => onClipPointer(e, clip, "move")}>
                                                <div className="evercut-clip-edge evercut-left" onPointerDown={(e) => onClipPointer(e, clip, "in")} />
                                                <span className="evercut-clip-label">{clip.text || asset?.name || "片段"}</span>
                                                <span className="evercut-clip-dur">{(clip.durationFrames / fps).toFixed(1)}s</span>
                                                <div className="evercut-clip-edge evercut-right" onPointerDown={(e) => onClipPointer(e, clip, "out")} />
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                        <div className="evercut-playhead" style={{ left: 92 + playhead * pxPerFrame }}
                            onPointerDown={(e) => {
                                const inner = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
                                startScrub(e, inner.left + 92);
                            }} />
                    </div>
                </div>
            </section>

            {notice && <div className="evercut-notice" onClick={() => setNotice("")}>{notice}</div>}
            {exportOpen && (
                <div className="evercut-modal-mask"><div className="evercut-modal">
                    <h3>导出工程文件</h3>
                    <p>浏览器里跑不了 FFmpeg，插件版不直接出 MP4。下载 <b>.evercut</b> 工程文件后，用 EverCut 独立版打开即可渲染导出（NVENC 硬件编码、响度目标、BGM 自动压低都在独立版）；工程格式与独立版/核心 CLI 完全一致，当前画幅 {ratioLabel(project.settings.width, project.settings.height)} {project.settings.width}×{project.settings.height} 会随工程带走。</p>
                    <p>注意：工程文件只存剪辑数据与素材引用，不含媒体本体。本地导入的素材在独立版打开时按文件名/路径重新关联；画布节点素材带 source 引用（projectId/nodeId/storageKey）。</p>
                    <div className="evercut-row evercut-end">
                        <button onClick={() => setExportOpen(false)}>关闭</button>
                        <button className="evercut-primary" onClick={() => { downloadJson(project); setExportOpen(false); setNotice("工程文件已下载"); }}>
                            <Download size={15} /> 下载 .evercut
                        </button>
                    </div>
                </div></div>
            )}
        </div>
    );
}

export const editorPage: PluginPage = {
    id: "evercut:editor",
    title: "剪辑台",
    icon: <Scissors size={16} />,
    navigation: true,
    Content: Editor,
};
