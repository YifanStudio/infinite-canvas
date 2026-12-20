// EverCut 剪辑工作室页面：复用 evercut/src/renderer/src/App.tsx 的界面与交互，
// 适配插件环境——无 window.evercut，素材走 File/objectURL 与画布节点 media.read，
// 工程走 ctx.projectData（无项目作用域时回退 ctx.storage），导出改为下载 .evercut 工程文件。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ArrowLeft, Captions, Home, Menu, Download, FolderOpen, Link2, Pause, Play, Plus, Redo2, RefreshCw, Save, Scissors,
    Shield, Trash2, Undo2, Upload, Volume2, VolumeX, Eye, EyeOff, Diamond, Palette, X, Clapperboard, AlertTriangle, CheckCircle2, ListChecks,
} from "lucide-react";
import type { PluginPage, PluginPageProps } from "@infinite-canvas/plugin-sdk";
import type { Asset, Clip, ColorGrade, Project, ProbedInfo, StoryboardShot, TextTemplate, Transform } from "../core/model";
import { NEUTRAL_COLOR, TEXT_TEMPLATES } from "../core/model";
import { COLOR_PRESETS, colorOf, cssFilter, defaultTransform, transformAt } from "../core/effects";
import { createProject, importManifest, projectDurationFrames, uid, validateProject } from "../core/model";
import { appendClip, deleteClip, moveClip, splitClip, trimClip } from "../core/timeline";
import { buildExportCommand } from "../core/export";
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

/** 解析 .cube 3D LUT（预览 canvas 用；导出走 FFmpeg lut3d 同一文本）。 */
function parseCube(text: string): { size: number; data: Float32Array } | null {
    let size = 0; const vals: number[] = [];
    for (const line of text.split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith("#") || t.startsWith("TITLE") || t.startsWith("DOMAIN")) continue;
        if (t.startsWith("LUT_3D_SIZE")) { size = Number(t.split(/\s+/)[1]); continue; }
        const parts = t.split(/\s+/).map(Number);
        if (parts.length === 3 && parts.every(Number.isFinite)) vals.push(...parts);
    }
    if (!size || vals.length < size * size * size * 3) return null;
    return { size, data: new Float32Array(vals) };
}
function applyLutToCanvas(video: HTMLVideoElement, canvas: HTMLCanvasElement, lut: { size: number; data: Float32Array }) {
    const w = Math.min(360, video.videoWidth || 360);
    const h = Math.round(w * (video.videoHeight || 640) / (video.videoWidth || 360));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const c2 = canvas.getContext("2d", { willReadFrequently: true });
    if (!c2 || !video.videoWidth) return;
    c2.drawImage(video, 0, 0, w, h);
    const img = c2.getImageData(0, 0, w, h); const d = img.data; const { size, data } = lut; const m = size - 1;
    for (let i = 0; i < d.length; i += 4) {
        const r = d[i] / 255 * m, g = d[i + 1] / 255 * m, b = d[i + 2] / 255 * m;
        const r0 = Math.floor(r), g0 = Math.floor(g), b0 = Math.floor(b);
        const r1 = Math.min(m, r0 + 1), g1 = Math.min(m, g0 + 1), b1 = Math.min(m, b0 + 1);
        const fr = r - r0, fg = g - g0, fb = b - b0;
        for (let ch = 0; ch < 3; ch++) {
            const at = (rr: number, gg: number, bb: number) => data[((bb * size + gg) * size + rr) * 3 + ch];
            const v = at(r0,g0,b0)*(1-fr)*(1-fg)*(1-fb) + at(r1,g0,b0)*fr*(1-fg)*(1-fb)
                + at(r0,g1,b0)*(1-fr)*fg*(1-fb) + at(r1,g1,b0)*fr*fg*(1-fb)
                + at(r0,g0,b1)*(1-fr)*(1-fg)*fb + at(r1,g0,b1)*fr*(1-fg)*fb
                + at(r0,g1,b1)*(1-fr)*fg*fb + at(r1,g1,b1)*fr*fg*fb;
            d[i + ch] = Math.max(0, Math.min(255, Math.round(v * 255)));
        }
    }
    c2.putImageData(img, 0, 0);
}

function Editor({ ctx }: PluginPageProps) {
    const [projects, setProjects] = useState<Project[]>(() => [createProject("未命名工程")]);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [view, setView] = useState<"overview" | "editor">("overview");
    const [menuOpen, setMenuOpen] = useState(false);
    const [newName, setNewName] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<null | { id: string; name: string }>(null);
    const [deleteNameInput, setDeleteNameInput] = useState("");
    const project = projects.find((x) => x.id === activeId) ?? projects[0];
    const setProject = useCallback((p: Project) => {
        setProjects((prev) => prev.some((x) => x.id === p.id) ? prev.map((x) => x.id === p.id ? p : x) : [...prev, p]);
        setActiveId(p.id);
    }, []);
    const [loaded, setLoaded] = useState(false);
    const [selected, setSelected] = useState<string | null>(null);
    const [playhead, setPlayhead] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [pxPerFrame, setPxPerFrame] = useState(3);
    const [safeArea, setSafeArea] = useState(true);
    const [exportOpen, setExportOpen] = useState(false);
    const [notice, setNotice] = useState("");
    const [proxyStatus, setProxyStatus] = useState<Record<string, string>>({});
    const [exportState, setExportState] = useState<{ phase: string; progress: number; error?: string; jobId?: string; encoder?: string }>({ phase: "idle", progress: 0 });
    const [exportQuality, setExportQuality] = useState<"douyin" | "master" | "draft">("douyin");
    const [exportLoudness, setExportLoudness] = useState(true);
    const [exportDuck, setExportDuck] = useState(true);
    const [renderHealth, setRenderHealth] = useState<{ ffmpeg: boolean; nvenc: boolean } | null>(null);
    // AI 短剧专属层（1.3.0）
    const [dramaOpen, setDramaOpen] = useState(false);
    const [shotForm, setShotForm] = useState({ no: "", durationSec: "4", dialogue: "", shotSize: "" });
    const [defectNote, setDefectNote] = useState("");
    const [continuity, setContinuity] = useState<{ pair: number; tail: string; head: string; checked: Record<number, boolean> } | null>(null);
    const storyboardInputRef = useRef<HTMLInputElement>(null);
    useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 3500); return () => clearTimeout(t); }, [notice]);
    const [canvasNodes, setCanvasNodes] = useState<PendingNode[]>([]);
    const [canvasHint, setCanvasHint] = useState("");
    // assetId -> objectURL 运行时映射，不进工程 JSON。本地导入的媒体本体存宿主 ctx.files
// （插件私有 Blob 存储，键 media:<assetId>），页面卸载/刷新后自动恢复；画布素材按 source 恢复。
    const [urls, setUrls] = useState<Record<string, string>>({});
    const urlsRef = useRef<Record<string, string>>({});
    // 原片 objectURL（导出用）；urls 是预览 URL，大素材预览走代理、导出走原片。
    const origUrlsRef = useRef<Record<string, string>>({});
    const projectRef = useRef(project);
    projectRef.current = project;
    const projectDataOkRef = useRef<boolean | null>(null);
    const undoStack = useRef<Project[]>([]);
    const redoStack = useRef<Project[]>([]);
    const videoRef = useRef<HTMLVideoElement>(null);
    const importInputRef = useRef<HTMLInputElement>(null);
    const relinkInputRef = useRef<HTMLInputElement>(null);
    const projectInputRef = useRef<HTMLInputElement>(null);
    const lutInputRef = useRef<HTMLInputElement>(null);
    const previewRef = useRef<HTMLDivElement>(null);
    const lutCanvasRef = useRef<HTMLCanvasElement>(null);
    const relinkTargetRef = useRef<string | null>(null);
    const dragRef = useRef<{ clipId: string; mode: "move" | "in" | "out"; startX: number; orig: Project } | null>(null);
    const fps = project.settings.fps;
    const total = projectDurationFrames(project);
    const selClip = project.clips.find((c) => c.id === selected) ?? null;
    const selAsset = selClip?.assetId ? project.assets.find((a) => a.id === selClip.assetId) : null;

    const setAssetUrl = useCallback((assetId: string, url: string) => {
        // 原片 URL 不撤销：预览切代理后导出仍要 fetch 原片。
        if (!origUrlsRef.current[assetId]) origUrlsRef.current[assetId] = url;
        const old = urlsRef.current[assetId];
        if (old && old !== url && old !== origUrlsRef.current[assetId]) URL.revokeObjectURL(old);
        urlsRef.current = { ...urlsRef.current, [assetId]: url };
        setUrls(urlsRef.current);
    }, []);
    const setPreviewUrl = useCallback((assetId: string, url: string) => {
        const old = urlsRef.current[assetId];
        if (old && old !== url && old !== origUrlsRef.current[assetId]) URL.revokeObjectURL(old);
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
    const projectsRef2 = useRef(projects); projectsRef2.current = projects;
    const persist = useCallback(async (p: Project, explicit: boolean) => {
        await ctx.storage.set("evercut:library", { projects: projectsRef2.current }).catch(() => {});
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
    }, [projects, project, loaded, persist]);
    // 地址即状态：?project=<id> 直达/刷新恢复对应工程；无参数回总览。
    useEffect(() => {
        if (!loaded) return;
        const sync = () => {
            const wanted = new URLSearchParams(window.location.search).get("project");
            if (wanted && projectsRef2.current.some((x) => x.id === wanted)) {
                setActiveId(wanted); setView("editor");
            } else if (!wanted) setView("overview");
        };
        window.addEventListener("popstate", sync);
        const t = setInterval(sync, 800);
        return () => { window.removeEventListener("popstate", sync); clearInterval(t); };
    }, [loaded]);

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

    /** 大素材代理：本地服务 FFmpeg 生成 720p 低清代理，预览用代理、导出用原片。
     *  纯 Web 模式无本地服务时生成失败，明确标注并回退原片预览，不假装。 */
    const generateProxy = useCallback(async (asset: Asset, blob: Blob) => {
        if (asset.kind !== "video") return;
        if ((asset.width ?? 0) <= 960 && (asset.height ?? 0) <= 960 && blob.size <= 20 * 1024 * 1024) return;
        setProxyStatus((m) => ({ ...m, [asset.id]: "代理生成中…" }));
        try {
            const res = await fetch(`/api/evercut/proxy?name=${encodeURIComponent(asset.name)}`, { method: "POST", body: blob });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
            const proxy = await res.blob();
            await ctx.files.write(`proxy:${asset.id}`, proxy).catch(() => {});
            setPreviewUrl(asset.id, URL.createObjectURL(proxy));
            setProxyStatus((m) => ({ ...m, [asset.id]: "代理预览 · 导出用原片" }));
        } catch {
            setProxyStatus((m) => ({ ...m, [asset.id]: "代理不可用 · 原片预览" }));
        }
    }, [ctx, setPreviewUrl]);
    /** 恢复时优先挂已有代理预览；没有代理的大素材后台补生成。 */
    const attachProxy = useCallback(async (asset: Asset) => {
        if (asset.kind !== "video") return;
        const proxy = await ctx.files.read(`proxy:${asset.id}`).catch(() => null);
        if (proxy) {
            setPreviewUrl(asset.id, URL.createObjectURL(proxy));
            setProxyStatus((m) => ({ ...m, [asset.id]: "代理预览 · 导出用原片" }));
            return;
        }
        const orig = origUrlsRef.current[asset.id];
        if (orig && ((asset.width ?? 0) > 960 || (asset.height ?? 0) > 960)) {
            const blob = await fetch(orig).then((r) => r.blob()).catch(() => null);
            if (blob) void generateProxy(asset, blob);
        }
    }, [ctx, setPreviewUrl, generateProxy]);

    /** 工程重开/切回页面后恢复素材预览：本地素材读 ctx.files 本体，画布素材按 storageKey。 */
    const restoreSourceUrls = useCallback(async (p: Project) => {
        for (const asset of p.assets) {
            if (urlsRef.current[asset.id]) continue;
            try {
                const local = await ctx.files.read(`media:${asset.id}`).catch(() => null);
                if (local) { setAssetUrl(asset.id, URL.createObjectURL(local)); void attachProxy(asset); continue; }
                if (!asset.source?.storageKey) continue;
                const blob = await ctx.media.read(asset.source.storageKey, undefined, ctx.signal);
                setAssetUrl(asset.id, URL.createObjectURL(blob));
                void attachProxy(asset);
            } catch { /* 本体不在/节点已删：留「需重新关联」 */ }
        }
    }, [ctx, setAssetUrl, attachProxy]);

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
            // 节点加入的主链路是画布里点「加入剪辑工作室时间线」走待加入队列。
            setCanvasNodes([]);
            setCanvasHint("此页面未绑定画布项目：在画布里选中视频节点，点工具条/右键「加入剪辑工作室时间线」，再回来即自动上轨。");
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
            const lib = await ctx.storage.get<{ projects: Project[] }>("evercut:library").catch(() => null);
            if (cancelled) return;
            const libProjects = (lib?.projects ?? []).filter((x) => x?.schemaVersion === 1);
            const list = libProjects.length ? libProjects : [initial ?? createProject("未命名工程")];
            if (initial && libProjects.length && !libProjects.some((x) => x.id === initial!.id)
                && initial.clips.length) list.unshift(initial);
            setProjects(list);
            const wanted = new URLSearchParams(window.location.search).get("project");
            let current = list.find((x) => x.id === wanted) ?? list[0];
            setActiveId(current.id);
            if (wanted && current.id === wanted) setView("editor");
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
        v.volume = clipGain(mainClip, playhead, false, false);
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

    const overlayClips = useMemo(() => project.clips
        .filter((c) => c.trackId === "track_overlay" && playhead >= c.startFrame && playhead < c.startFrame + c.durationFrames)
        .sort((a, b) => a.startFrame - b.startFrame), [project.clips, playhead]);
    /** 预览混播增益：音量 dB + 淡入淡出；BGM 在配音在场时自动压低（导出 sidechain 的预览近似）。 */
    const voiceActive = project.clips.some((c) => c.trackId === "track_voice" && playhead >= c.startFrame && playhead < c.startFrame + c.durationFrames);
    const clipGain = useCallback((clip: Clip, ph: number, isBgm: boolean, duck: boolean) => {
        const local = ph - clip.startFrame;
        let g = Math.pow(10, clip.volumeDb / 20);
        if (clip.fadeInFrames > 0) g *= Math.max(0, Math.min(1, local / clip.fadeInFrames));
        if (clip.fadeOutFrames > 0) g *= Math.max(0, Math.min(1, (clip.durationFrames - local) / clip.fadeOutFrames));
        if (isBgm && duck) g *= 0.25;
        return Math.min(1, Math.max(0, g));
    }, []);
    // 配音/BGM 混播元素同步：多 media 元素共用播放头时钟，漂移超 0.3s 纠偏防失步。
    const mixClips = useMemo(() => project.clips.filter((c) =>
        (c.trackId === "track_voice" || c.trackId === "track_bgm")
        && playhead >= c.startFrame && playhead < c.startFrame + c.durationFrames), [project.clips, playhead]);
    useEffect(() => {
        const root = previewRef.current; if (!root) return;
        root.querySelectorAll<HTMLAudioElement>("audio[data-mix-clip]").forEach((el) => {
            const clip = mixClips.find((c) => c.id === el.dataset.mixClip);
            if (!clip) return;
            const track = project.tracks.find((t) => t.id === clip.trackId);
            const target = (clip.sourceInFrame + (playhead - clip.startFrame) * clip.speed) / fps;
            if (Math.abs(el.currentTime - target) > 0.3) el.currentTime = target;
            el.playbackRate = clip.speed;
            el.muted = !!track?.muted;
            el.volume = clipGain(clip, playhead, clip.trackId === "track_bgm", voiceActive);
            if (playing && el.paused) el.play().catch(() => {});
            if (!playing && !el.paused) el.pause();
        });
    }, [mixClips, playhead, playing, fps, project.tracks, clipGain, voiceActive]);
    // 叠加轨预览同步（画中画可见可拖 + 原声混播）
    useEffect(() => {
        const root = previewRef.current; if (!root) return;
        root.querySelectorAll<HTMLVideoElement>("video[data-overlay-clip]").forEach((v) => {
            const clip = overlayClips.find((c) => c.id === v.dataset.overlayClip);
            if (!clip) return;
            const target = (clip.sourceInFrame + (playhead - clip.startFrame) * clip.speed) / fps;
            if (Math.abs(v.currentTime - target) > 0.3) v.currentTime = target;
            v.playbackRate = clip.speed;
            const track = project.tracks.find((t) => t.id === clip.trackId);
            v.muted = !!track?.muted;
            v.volume = clipGain(clip, playhead, false, false);
            if (playing && v.paused) v.play().catch(() => {});
            if (!playing && !v.paused) v.pause();
        });
    }, [overlayClips, playhead, playing, fps, project.tracks, clipGain]);
    // LUT 预览：canvas 三线性采样（导出 lut3d 四面体插值，观感对齐）
    const mainLut = useMemo(() => (mainClip?.color?.lut ? parseCube(mainClip.color.lut.cube) : null), [mainClip?.color?.lut]);
    useEffect(() => {
        if (!mainLut) return;
        let raf = 0;
        const draw = () => {
            const v = videoRef.current, cv = lutCanvasRef.current;
            if (v && cv && v.readyState >= 2) applyLutToCanvas(v, cv, mainLut);
            raf = requestAnimationFrame(draw);
        };
        raf = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(raf);
    }, [mainLut, mainUrl]);

    /** 画中画拖拽：预览区内拖动定位 / 右下角拖缩放，与关键帧共用变换模型。 */
    const onPipPointer = (e: React.PointerEvent, clip: Clip, mode: "move" | "resize") => {
        e.stopPropagation(); e.preventDefault(); setSelected(clip.id);
        const rect = previewRef.current?.getBoundingClientRect();
        if (!rect) return;
        const orig = transformAt(clip, Math.max(0, Math.min(clip.durationFrames, Math.round(playhead - clip.startFrame))), "overlay");
        const startX = e.clientX, startY = e.clientY;
        const origProject = projectRef.current;
        const move = (ev: PointerEvent) => {
            const dx = (ev.clientX - startX) / rect.width, dy = (ev.clientY - startY) / rect.height;
            const patch: Partial<Transform> = mode === "move"
                ? { x: Math.max(-0.5, Math.min(1, orig.x + dx)), y: Math.max(-0.5, Math.min(1, orig.y + dy)) }
                : { scale: Math.max(0.05, Math.min(1.5, orig.scale + dx)) };
            // 拖动中直接改工程（不进撤销栈），松手时把原工程压栈
            const local = Math.max(0, Math.min(clip.durationFrames, Math.round(playhead - clip.startFrame)));
            const clips = projectRef.current.clips.map((c) => {
                if (c.id !== clip.id) return c;
                if (c.keyframes?.length) {
                    const cur = transformAt(c, local, "overlay");
                    return { ...c, keyframes: [...c.keyframes.filter((k) => k.frame !== local),
                        { ...cur, ...patch, frame: local, easing: c.keyframes.find((k) => k.frame === local)?.easing ?? "linear" as const }]
                        .sort((a, b) => a.frame - b.frame) };
                }
                return { ...c, transform: { ...(c.transform ?? defaultTransform("overlay")), ...patch } };
            });
            setProject({ ...projectRef.current, clips });
        };
        const up = () => {
            window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
            undoStack.current.push(origProject);
        };
        window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    };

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
        added.forEach((asset, i) => void generateProxy(asset, probed[i].file));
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
            setProject(parsed); setView("editor"); { const u = new URL(window.location.href); u.searchParams.set("project", parsed.id); window.history.pushState(null, "", u); window.dispatchEvent(new PopStateEvent("popstate")); } setPlayhead(0); setSelected(null);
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
    const addToVoice = (asset: Asset) => {
        const clip = appendClip(projectRef.current, asset.id, "track_voice", Math.min(asset.durationFrames, 5 * fps));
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

    // ---- 关键帧 + 调色（第二批） ----
    const selKind = selClip ? project.tracks.find((t) => t.id === selClip.trackId)?.kind ?? "main" : "main";
    const selLocalFrame = selClip ? Math.max(0, Math.min(selClip.durationFrames, Math.round(playhead - selClip.startFrame))) : 0;
    const selTransform: Transform = selClip ? transformAt(selClip, selLocalFrame, selKind) : defaultTransform("main");
    const selKfAtPlayhead = selClip?.keyframes?.find((k) => k.frame === selLocalFrame) ?? null;
    const selColor: ColorGrade = selClip ? colorOf(selClip) : { ...NEUTRAL_COLOR };
    /** 改变换：有关键帧时写播放头处关键帧（没有则新建），无关键帧写基础变换。 */
    const setTransformProp = (clip: Clip, kind: string, patch: Partial<Transform>) => {
        const local = Math.max(0, Math.min(clip.durationFrames, Math.round(playhead - clip.startFrame)));
        if (clip.keyframes?.length) {
            const cur = transformAt(clip, local, kind);
            const kfs = clip.keyframes.filter((k) => k.frame !== local);
            const easing = clip.keyframes.find((k) => k.frame === local)?.easing ?? "linear";
            patchClip(clip.id, { keyframes: [...kfs, { ...cur, ...patch, frame: local, easing }].sort((a, b) => a.frame - b.frame) });
        } else {
            patchClip(clip.id, { transform: { ...(clip.transform ?? defaultTransform(kind)), ...patch } });
        }
    };
    const addKeyframe = () => {
        if (!selClip) return;
        const kfs = (selClip.keyframes ?? []).filter((k) => k.frame !== selLocalFrame);
        patchClip(selClip.id, { keyframes: [...kfs, { ...selTransform, frame: selLocalFrame, easing: selKfAtPlayhead?.easing ?? "linear" }].sort((a, b) => a.frame - b.frame) });
        setNotice(`已在 ${fmtTime(selClip.startFrame + selLocalFrame, fps)} 打关键帧`);
    };
    const deleteKeyframe = () => {
        if (!selClip) return;
        patchClip(selClip.id, { keyframes: (selClip.keyframes ?? []).filter((k) => k.frame !== selLocalFrame) });
    };
    const setColor = (patch: Partial<ColorGrade>) => {
        if (!selClip) return;
        patchClip(selClip.id, { color: { ...selColor, ...patch, preset: patch.preset ?? "自定义" } });
    };
    const importLut = async (file: File) => {
        if (!selClip) return;
        const text = await file.text();
        if (!parseCube(text)) { setNotice("LUT 导入失败：不是有效的 .cube 3D LUT"); return; }
        patchClip(selClip.id, { color: { ...selColor, lut: { name: file.name, cube: text } } });
        setNotice(`已导入 LUT「${file.name}」（随工程保存，导出走 FFmpeg lut3d）`);
    };
    const addToOverlay = (asset: Asset) => {
        const clip = appendClip(projectRef.current, asset.id, "track_overlay", Math.min(asset.durationFrames, 5 * fps));
        clip.transform = defaultTransform("overlay");
        patchClips([...projectRef.current.clips, clip]);
        setSelected(clip.id);
        setNotice("已加入叠加轨（画中画）：在预览区拖动定位、拖右下角缩放");
    };

    // ---- AI 短剧专属层：分镜对照 / 可用区间与瑕疵 / 字卡模板 / 发布质检 ----
    const storyboard = project.storyboard ?? [];
    const shotActual = (shot: StoryboardShot) =>
        project.clips.filter((c) => c.shotId === shot.id).reduce((m, c) => m + c.durationFrames, 0) / fps;
    const importStoryboard = async (file: File) => {
        try {
            const raw = JSON.parse(await file.text());
            const rows: unknown[] = Array.isArray(raw) ? raw : raw.shots ?? raw.storyboard ?? [];
            const shots: StoryboardShot[] = rows.map((r, i) => {
                const o = r as Record<string, unknown>;
                return {
                    id: String(o.id ?? uid("shot")),
                    no: String(o.no ?? o.shot ?? o["镜号"] ?? i + 1),
                    durationSec: Number(o.durationSec ?? o.duration ?? o["时长"] ?? 4) || 4,
                    dialogue: o.dialogue ? String(o.dialogue) : o["台词"] ? String(o["台词"]) : undefined,
                    shotSize: o.shotSize ? String(o.shotSize) : o["景别"] ? String(o["景别"]) : undefined,
                    note: o.note ? String(o.note) : undefined,
                };
            });
            if (!shots.length) throw new Error("分镜表为空（需 JSON 数组：no/durationSec/dialogue/shotSize）");
            commit({ ...projectRef.current, storyboard: shots });
            setNotice(`已导入分镜表 ${shots.length} 镜，计划总时长 ${shots.reduce((m, x) => m + x.durationSec, 0).toFixed(1)}s`);
        } catch (err) { setNotice(`分镜表导入失败：${err instanceof Error ? err.message : String(err)}`); }
    };
    const addShot = () => {
        const shot: StoryboardShot = { id: uid("shot"), no: shotForm.no || String(storyboard.length + 1),
            durationSec: Number(shotForm.durationSec) || 4, dialogue: shotForm.dialogue || undefined, shotSize: shotForm.shotSize || undefined };
        commit({ ...projectRef.current, storyboard: [...storyboard, shot] });
        setShotForm({ no: "", durationSec: "4", dialogue: "", shotSize: "" });
    };
    /** 一键粗剪：视频素材按素材库顺序对分镜逐镜上主轨，按计划时长裁切，可用区间入点优先。 */
    const roughCut = () => {
        const p = projectRef.current;
        const shots = p.storyboard ?? [];
        const videos = p.assets.filter((a) => a.kind === "video");
        if (!shots.length || !videos.length) { setNotice("一键粗剪需要先有分镜表和视频素材"); return; }
        let cursor = 0;
        const clips: Clip[] = p.clips.filter((c) => c.trackId !== "track_main");
        shots.forEach((shot, i) => {
            const asset = videos[Math.min(i, videos.length - 1)];
            const inFrame = asset.usableRange?.inFrame ?? 0;
            const avail = Math.max(1, (asset.usableRange?.outFrame ?? asset.durationFrames) - inFrame);
            const dur = Math.max(1, Math.min(Math.round(shot.durationSec * fps), avail));
            clips.push({ id: uid("clip"), assetId: asset.id, trackId: "track_main", startFrame: cursor,
                durationFrames: dur, sourceInFrame: inFrame, speed: 1, volumeDb: 0,
                fadeInFrames: 0, fadeOutFrames: 0, transitionIn: null, shotId: shot.id });
            cursor += dur;
        });
        commit({ ...p, clips });
        setPlayhead(0);
        setNotice(`已按分镜粗剪 ${shots.length} 镜，总时长 ${(cursor / fps).toFixed(1)}s（主轨原有片段已替换，Ctrl+Z 可撤销）`);
    };
    const selSourceFrame = selClip ? selClip.sourceInFrame + Math.round((playhead - selClip.startFrame) * selClip.speed) : 0;
    const patchAsset = (id: string, patch: Partial<Asset>) =>
        commit({ ...projectRef.current, assets: projectRef.current.assets.map((a) => a.id === id ? { ...a, ...patch } : a) });
    const setUsable = (edge: "in" | "out") => {
        if (!selAsset) return;
        const cur = selAsset.usableRange ?? { inFrame: 0, outFrame: selAsset.durationFrames };
        const next = edge === "in" ? { ...cur, inFrame: Math.min(selSourceFrame, cur.outFrame - 1) }
            : { ...cur, outFrame: Math.max(selSourceFrame, cur.inFrame + 1) };
        patchAsset(selAsset.id, { usableRange: next });
        setNotice(`可用区间 ${fmtTime(next.inFrame, fps)} – ${fmtTime(next.outFrame, fps)}`);
    };
    const addDefect = () => {
        if (!selAsset) return;
        patchAsset(selAsset.id, { defects: [...(selAsset.defects ?? []),
            { id: uid("defect"), frame: selSourceFrame, note: defectNote || "瑕疵" }] });
        setDefectNote("");
        setNotice(`已在素材 ${fmtTime(selSourceFrame, fps)} 标瑕疵`);
    };
    const clipDefects = (clip: Clip) => {
        const asset = clip.assetId ? project.assets.find((a) => a.id === clip.assetId) : null;
        if (!asset?.defects?.length) return [];
        const end = clip.sourceInFrame + clip.durationFrames * clip.speed;
        return asset.defects.filter((d) => d.frame >= clip.sourceInFrame && d.frame <= end);
    };
    const addTextTemplate = (template: TextTemplate) => {
        const tpl = TEXT_TEMPLATES[template];
        const dur = template === "ai-badge" ? Math.max(total, 3 * fps) : template === "title" || template === "endcard" ? 3 * fps : 2 * fps;
        const clip: Clip = { id: uid("clip"), assetId: null, trackId: "track_subtitle",
            startFrame: template === "ai-badge" ? 0 : Math.round(playhead), durationFrames: dur,
            sourceInFrame: 0, speed: 1, volumeDb: 0, fadeInFrames: 0, fadeOutFrames: 0,
            text: tpl.sample, textStyle: { template } };
        patchClips([...projectRef.current.clips, clip]);
        setSelected(clip.id);
        setNotice(`已加${tpl.label}到字幕轨，选中后在属性里改文字`);
    };
    /** 发布质检：逐项通过/警告（响度目标、安全区、黑边空档、缺失素材、时长对账、瑕疵入镜）。 */
    const qcItems = useMemo(() => {
        const items: { ok: boolean; label: string }[] = [];
        items.push({ ok: exportLoudness, label: exportLoudness ? "响度：导出标准化 -14 LUFS" : "响度：未开标准化，成片响度不可控" });
        const portrait = project.settings.height > project.settings.width;
        const subOk = !portrait || (project.subtitleStyle.bottomMargin >= 140 && project.subtitleStyle.fontSize <= 56);
        items.push({ ok: subOk, label: subOk ? "字幕安全区：距底/字号在抖音安全区内" : `字幕安全区：距底 ${project.subtitleStyle.bottomMargin} 或字号 ${project.subtitleStyle.fontSize} 可能被底部 UI 遮挡` });
        const main = project.clips.filter((c) => c.trackId === "track_main").sort((a, b) => a.startFrame - b.startFrame);
        let gap = main.length && main[0].startFrame > 0 ? main[0].startFrame : 0;
        for (let i = 1; i < main.length; i++) gap = Math.max(gap, main[i].startFrame - (main[i - 1].startFrame + main[i - 1].durationFrames));
        items.push({ ok: gap <= 0, label: gap <= 0 ? "黑边/空档：主轨无空档" : `黑边/空档：主轨有 ${(gap / fps).toFixed(2)}s 空档（导出为黑场）` });
        const missing = project.assets.filter((a) => project.clips.some((c) => c.assetId === a.id) && !urls[a.id]);
        items.push({ ok: !missing.length, label: missing.length ? `缺失素材：${missing.map((a) => a.name).join("、")} 未关联` : "缺失素材：全部已关联" });
        const plan = storyboard.reduce((m, x) => m + x.durationSec, 0);
        items.push({ ok: !plan || Math.abs(total / fps - plan) <= Math.max(1, plan * 0.1),
            label: plan ? `总时长：实际 ${(total / fps).toFixed(1)}s / 分镜计划 ${plan.toFixed(1)}s` : `总时长：${(total / fps).toFixed(1)}s（无分镜表，未对账）` });
        const badDefects = project.clips.flatMap((c) => clipDefects(c));
        items.push({ ok: !badDefects.length, label: badDefects.length ? `瑕疵入镜：${badDefects.length} 处（${badDefects.map((d) => d.note).join("、")}）` : "瑕疵入镜：无" });
        const missingShots = storyboard.filter((x) => shotActual(x) === 0);
        if (storyboard.length) items.push({ ok: !missingShots.length,
            label: missingShots.length ? `缺镜：镜 ${missingShots.map((x) => x.no).join("、")} 未上轨` : "缺镜：分镜全部上轨" });
        return items;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [project, urls, total, fps, exportLoudness]);
    /** 连续性检查：相邻主轨片段尾帧/头帧抽帧并排，人工确认（不做 AI 判定）。 */
    const captureFrame = (url: string, sec: number): Promise<string> => new Promise((resolve) => {
        const v = document.createElement("video");
        v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
        const done = () => {
            const cv = document.createElement("canvas");
            cv.width = 360; cv.height = Math.max(1, Math.round(360 * (v.videoHeight || 640) / (v.videoWidth || 360)));
            cv.getContext("2d")?.drawImage(v, 0, 0, cv.width, cv.height);
            resolve(cv.toDataURL("image/jpeg", 0.8));
        };
        v.onloadedmetadata = () => { v.currentTime = Math.min(sec, Math.max(0, v.duration - 0.05)); };
        v.onseeked = done;
        v.onerror = () => resolve("");
        setTimeout(() => resolve(""), 6000);
    });
    const openContinuity = async (pair: number, checked: Record<number, boolean>) => {
        const main = projectRef.current.clips.filter((c) => c.trackId === "track_main").sort((a, b) => a.startFrame - b.startFrame);
        if (main.length < 2) { setNotice("连续性检查需要主轨至少 2 个片段"); return; }
        const i = Math.max(0, Math.min(pair, main.length - 2));
        const a = main[i], b = main[i + 1];
        const urlA = a.assetId ? urlsRef.current[a.assetId] : undefined;
        const urlB = b.assetId ? urlsRef.current[b.assetId] : undefined;
        if (!urlA || !urlB) { setNotice("相邻片段有素材未关联，先重新关联再查连续性"); return; }
        const [tail, head] = await Promise.all([
            captureFrame(urlA, (a.sourceInFrame + a.durationFrames * a.speed) / fps - 0.04),
            captureFrame(urlB, b.sourceInFrame / fps + 0.04),
        ]);
        setContinuity({ pair: i, tail, head, checked });
    };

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
            if (dragRef.current) {
                undoStack.current.push(dragRef.current.orig);
                const clip = projectRef.current.clips.find((c) => c.id === dragRef.current!.clipId);
                if (clip && dragRef.current.mode !== "move") {
                    const asset = clip.assetId ? projectRef.current.assets.find((a) => a.id === clip.assetId) : null;
                    const bad = clipDefects(clip);
                    const end = clip.sourceInFrame + clip.durationFrames * clip.speed;
                    const outUsable = asset?.usableRange && (clip.sourceInFrame < asset.usableRange.inFrame || end > asset.usableRange.outFrame);
                    if (bad.length) setNotice(`注意：片段内含瑕疵点（${bad.map((d) => d.note).join("、")}），裁切已切进瑕疵区`);
                    else if (outUsable) setNotice("注意：片段已超出素材可用区间");
                }
                dragRef.current = null;
            }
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

    /** 一键导出 MP4：插件生成 FFmpeg 参数（占位符），本地服务受限执行，进度轮询，成片下载。 */
    const doExport = async () => {
        const p = projectRef.current;
        setExportState({ phase: "准备素材", progress: 0 });
        try {
            const usedIds = [...new Set(p.clips.map((c) => c.assetId).filter(Boolean))] as string[];
            const assets: { id: string; name: string; size: number }[] = [];
            const blobs: Blob[] = [];
            for (const id of usedIds) {
                const asset = p.assets.find((a) => a.id === id)!;
                const url = origUrlsRef.current[id] ?? urlsRef.current[id];
                if (!url) throw new Error(`素材「${asset.name}」未关联，先重新关联再导出`);
                const blob = await fetch(url).then((r) => r.blob());
                assets.push({ id, name: asset.name, size: blob.size });
                blobs.push(blob);
            }
            const common = {
                outputPath: "evercut-output", quality: exportQuality,
                loudnessTargetLufs: exportLoudness ? -14 : null, duckBgm: exportDuck,
                fontFile: "evercut-font",
                resolvePath: (id: string) => `evercut-asset:${id}`,
                resolveLutPath: (c: Clip) => `evercut-lut:${c.id}`,
            };
            const cmdX = buildExportCommand(p, { ...common, encoder: "x264" });
            const cmdN = buildExportCommand(p, { ...common, encoder: "nvenc" });
            const luts = p.clips.filter((c) => c.color?.lut).map((c) => ({ clipId: c.id, text: c.color!.lut!.cube }));
            const header = new TextEncoder().encode(JSON.stringify({
                argvX264: cmdX.args, argvNvenc: cmdN.args, durationSec: cmdX.durationSec,
                fileName: `${p.name || "evercut"}.mp4`, assets, luts,
            }));
            const len = new Uint8Array(4);
            new DataView(len.buffer).setUint32(0, header.length);
            const body = new Blob([len, header, ...blobs]);
            setExportState({ phase: "上传素材", progress: 0 });
            const jobId = await new Promise<string>((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open("POST", "/api/evercut/render");
                xhr.upload.onprogress = (e) => { if (e.lengthComputable) setExportState({ phase: "上传素材", progress: e.loaded / e.total * 0.3 }); };
                xhr.onload = () => {
                    try {
                        const j = JSON.parse(xhr.responseText);
                        if (xhr.status === 200 && j.jobId) resolve(j.jobId);
                        else reject(new Error(j.error ?? `HTTP ${xhr.status}`));
                    } catch { reject(new Error("本地服务无响应（纯 Web 模式不能导出，请用本地版 Everboard）")); }
                };
                xhr.onerror = () => reject(new Error("连不上本地服务（纯 Web 模式不能导出，请用本地版 Everboard）"));
                xhr.send(body);
            });
            for (;;) {
                await new Promise((r) => setTimeout(r, 600));
                const j = await fetch(`/api/evercut/render/${jobId}`).then((r) => r.json());
                if (j.status === "done") { setExportState({ phase: "完成", progress: 1, jobId, encoder: j.encoder }); break; }
                if (j.status === "error") throw new Error(j.error ?? "渲染失败");
                setExportState({ phase: "渲染中", progress: 0.3 + (j.progress ?? 0) * 0.7 });
            }
        } catch (err) {
            setExportState({ phase: "失败", progress: 0, error: err instanceof Error ? err.message : String(err) });
        }
    };
    useEffect(() => {
        if (!exportOpen) return;
        fetch("/api/evercut/health").then((r) => r.json()).then((j) => setRenderHealth({ ffmpeg: !!j.ffmpeg, nvenc: !!j.nvenc }))
            .catch(() => setRenderHealth({ ffmpeg: false, nvenc: false }));
    }, [exportOpen]);

    const timelineWidth = Math.max(900, (total + fps * 5) * pxPerFrame);
    const missingCount = project.assets.filter((a) => !urls[a.id]).length;
    const openCutProject = (p: Project) => {
        setActiveId(p.id); setView("editor"); setPlayhead(0); setSelected(null);
        const url = new URL(window.location.href);
        url.searchParams.set("project", p.id);
        window.history.pushState(null, "", url);
        window.dispatchEvent(new PopStateEvent("popstate"));
        void restoreSourceUrls(p);
    };
    const createCutProject = () => {
        const p = createProject(newName.trim() || "未命名工程");
        setProjects((prev) => [...prev, p]); setNewName(""); openCutProject(p);
    };
    const deleteCutProject = () => {
        if (!deleteTarget) return;
        const id = deleteTarget.id;
        setProjects((prev) => {
            const rest = prev.filter((x) => x.id !== id);
            return rest.length ? rest : [createProject("未命名工程")];
        });
        if (activeId === id) setActiveId(null);
        setDeleteTarget(null); setDeleteNameInput("");
        setNotice(`已删除工程《${deleteTarget.name}》`);
    };
    if (view === "overview") return (
        <div className="evercut-root">
            <input ref={projectInputRef} className="evercut-hidden-input" type="file" accept=".evercut,.json,application/json"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importProjectFile(f); e.target.value = ""; }} />
            <div className="evercut-overview">
                <div className="evercut-ov-head">
                    <div><h1>剪辑工作室</h1><p>全部剪辑工程 · 点卡进入时间线工作台</p></div>
                    <div className="evercut-ov-actions">
                        <input value={newName} placeholder="新工程名（可空）" aria-label="新工程名"
                            onChange={(e) => setNewName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") createCutProject(); }} />
                        <button className="evercut-primary" onClick={createCutProject}><Plus size={14} />新建工程</button>
                        <button onClick={() => projectInputRef.current?.click()}><FolderOpen size={14} />导入工程</button>
                    </div>
                </div>
                <div className="evercut-ov-grid">
                    {projects.map((p, i) => {
                        const dur = projectDurationFrames(p) / p.settings.fps;
                        const defects = p.assets.reduce((n, a) => n + (a.defects?.length ?? 0), 0);
                        const coverAsset = p.clips.filter((c) => c.trackId === "track_main")
                            .sort((a, b) => a.startFrame - b.startFrame)
                            .map((c) => p.assets.find((a) => a.id === c.assetId)).find(Boolean);
                        const coverUrl = coverAsset && p.id === project.id ? urls[coverAsset.id] : undefined;
                        return (
                        <article key={p.id} className="evercut-ov-card" tabIndex={0} role="button"
                            aria-label={`打开工程《${p.name}》`} onClick={() => openCutProject(p)}
                            onKeyDown={(e) => { if (e.key === "Enter") openCutProject(p); }}>
                            <div className={`evercut-ov-cover evercut-cover-${i % 4}`}>
                                {coverUrl && coverAsset?.kind === "video"
                                    ? <video src={coverUrl} muted playsInline preload="metadata" />
                                    : coverUrl && coverAsset?.kind === "image" ? <img src={coverUrl} alt="" />
                                    : <b>{p.name}</b>}
                            </div>
                            <div className="evercut-ov-body">
                                <div className="evercut-ov-tags">
                                    <span className="evercut-badge">{p.clips.length ? "剪辑中" : "未开始"}</span>
                                    <span className="evercut-badge">{ratioLabel(p.settings.width, p.settings.height)} {p.settings.width}×{p.settings.height}</span>
                                    {defects > 0 && <span className="evercut-badge evercut-qc">待质检 {defects}</span>}
                                </div>
                                <p>时长 {dur.toFixed(1)} 秒 · 片段 {p.clips.length} · 素材 {p.assets.length}
                                    {p.storyboard?.length ? ` · 分镜 ${p.storyboard.length} 镜` : ""}</p>
                                <div className="evercut-ov-foot"><span>{p.updatedAt.slice(0, 10)} 更新</span>
                                    <button className="evercut-ov-del" aria-label={`删除工程《${p.name}》`} title="删除这个剪辑工程"
                                        onClick={(e) => { e.stopPropagation(); setDeleteNameInput("");
                                            setDeleteTarget({ id: p.id, name: p.name }); }}>
                                        <Trash2 size={13} />删除</button></div>
                            </div>
                        </article>); })}
                    <button className="evercut-ov-new" onClick={createCutProject}>
                        <Plus size={30} /><b>新建工程</b><span>导入素材或从画布节点上轨开始</span>
                    </button>
                </div>
            </div>
            {deleteTarget && (
                <div className="evercut-modal-backdrop" onClick={() => setDeleteTarget(null)}>
                    <div className="evercut-modal" role="alertdialog" aria-label={`删除工程《${deleteTarget.name}》`}
                        onClick={(e) => e.stopPropagation()}>
                        <div className="evercut-modal-head"><b>删除工程《{deleteTarget.name}》？</b>
                            <button onClick={() => setDeleteTarget(null)} aria-label="取消删除"><X size={14} /></button></div>
                        <p>将删除该工程的时间线、片段、素材引用与分镜对照，不可恢复。素材原文件不在工程内，不受影响。</p>
                        <label>输入工程名「{deleteTarget.name}」确认
                            <input value={deleteNameInput} aria-label="输入工程名确认删除"
                                onChange={(e) => setDeleteNameInput(e.target.value)} /></label>
                        <div className="evercut-modal-acts">
                            <button onClick={() => setDeleteTarget(null)}>取消</button>
                            <button className="evercut-danger"
                                disabled={deleteNameInput.trim() !== deleteTarget.name}
                                onClick={deleteCutProject}><Trash2 size={13} />确认删除</button>
                        </div>
                    </div>
                </div>
            )}
            {notice && <div className="evercut-notice">{notice}</div>}
        </div>
    );

    return (
        <div className="evercut-root" tabIndex={0} onKeyDown={onKeyDown}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); void importFiles([...e.dataTransfer.files]); }}>
            <input ref={importInputRef} className="evercut-hidden-input" type="file" multiple accept={MEDIA_ACCEPT}
                onChange={(e) => { void importFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <input ref={relinkInputRef} className="evercut-hidden-input" type="file" multiple accept={MEDIA_ACCEPT}
                onChange={(e) => { void relinkFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <input ref={lutInputRef} className="evercut-hidden-input" type="file" accept=".cube"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importLut(f); e.target.value = ""; }} />
            <input ref={storyboardInputRef} className="evercut-hidden-input" type="file" accept=".json,application/json"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importStoryboard(f); e.target.value = ""; }} />
            <input ref={projectInputRef} className="evercut-hidden-input" type="file" accept=".evercut,.json,application/json"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importProjectFile(f); e.target.value = ""; }} />
            <header className="evercut-topbar">
                <div className="evercut-menu-wrap" onKeyDown={(e) => { if (e.key === "Escape") setMenuOpen(false); }}>
                    <button className="evercut-menu-btn" aria-label="工作台菜单" aria-expanded={menuOpen}
                        onClick={() => setMenuOpen((o) => !o)}><Menu size={16} /></button>
                    {menuOpen && <>
                        <button className="evercut-menu-backdrop" aria-label="关闭菜单" onClick={() => setMenuOpen(false)} />
                        <div className="evercut-menu" role="menu">
                            <button role="menuitem" onClick={() => { setMenuOpen(false); setView("overview");
                                const url = new URL(window.location.href);
                                url.searchParams.delete("project");
                                window.history.pushState(null, "", url);
                                window.dispatchEvent(new PopStateEvent("popstate")); }}>
                                <ArrowLeft size={14} />全部工程</button>
                            <button role="menuitem" onClick={() => { window.location.assign("/"); }}>
                                <Home size={14} />主页</button>
                            <div className="evercut-menu-sep" />
                            <button role="menuitem" onClick={() => { setMenuOpen(false); projectInputRef.current?.click(); }}>
                                <FolderOpen size={14} />导入工程</button>
                        </div>
                    </>}
                </div>
                <button onClick={() => { setView("overview");
                    const url = new URL(window.location.href);
                    url.searchParams.delete("project");
                    window.history.pushState(null, "", url);
                    window.dispatchEvent(new PopStateEvent("popstate")); }}
                    title="返回全部工程"><ArrowLeft size={14} />全部工程</button>
                <div className="evercut-brand">Ever<span>Cut</span></div>
                <div className="evercut-crumb">剪辑工作室 / <input className="evercut-proj-name" value={project.name}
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
                <button className={dramaOpen ? "evercut-on" : ""} onClick={() => setDramaOpen((o) => !o)}><Clapperboard size={16} /> 短剧</button>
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
                                    {(a.durationFrames / fps).toFixed(1)}s{a.source ? " · 画布节点" : ""}{urls[a.id] ? "" : " · 需重新关联"}{proxyStatus[a.id] ? ` · ${proxyStatus[a.id]}` : ""}
                                    {a.usableRange ? ` · 可用 ${(a.usableRange.inFrame / fps).toFixed(1)}–${(a.usableRange.outFrame / fps).toFixed(1)}s` : ""}
                                    {a.defects?.length ? ` · 瑕疵 ${a.defects.length} 处` : ""}
                                </div>
                                {urls[a.id]
                                    ? <span className="evercut-row"><button className="evercut-mini" onClick={() => addToTimeline(a)}><Plus size={13} /> 上轨</button>
                                        {a.kind !== "audio" && <button className="evercut-mini" onClick={() => addToOverlay(a)}>叠加</button>}
                                        {a.kind === "audio" && <button className="evercut-mini" onClick={() => addToVoice(a)}>配音</button>}</span>
                                    : <button className="evercut-mini" onClick={() => { relinkTargetRef.current = a.id; relinkInputRef.current?.click(); }}><Link2 size={13} /> 重新关联</button>}
                            </div>
                        ))}
                        {!project.assets.length && <div className="evercut-empty">还没有素材。导入或加入画布节点后开始剪。</div>}
                    </div>
                </aside>

                <section className="evercut-preview-wrap">
                    <div ref={previewRef} className="evercut-preview" style={{
                        aspectRatio: `${project.settings.width}/${project.settings.height}`,
                        // 以 640px 高为基准按画幅算宽并封顶容器宽：竖版窄高、横屏宽扁，预览随画幅自适应。
                        width: `min(100%, ${Math.round(640 * project.settings.width / project.settings.height)}px)`,
                    }}>
                        {mainAsset && mainUrl && mainClip ? (() => {
                            const t = transformAt(mainClip, Math.max(0, Math.min(mainClip.durationFrames, Math.round(playhead - mainClip.startFrame))), "main");
                            const layerStyle: React.CSSProperties = {
                                transform: `translate(${t.x * 100}%, ${t.y * 100}%) scale(${t.scale})`,
                                opacity: t.opacity, filter: cssFilter(colorOf(mainClip)),
                            };
                            return (
                                <div className="evercut-main-layer" style={layerStyle}>
                                    {mainAsset.kind === "image"
                                        ? <img className="evercut-preview-img" src={mainUrl} alt="" />
                                        : <video ref={videoRef} playsInline />}
                                    {mainLut && mainAsset.kind !== "image" && <canvas ref={lutCanvasRef} className="evercut-lut-canvas" />}
                                </div>
                            );
                        })() : <div className="evercut-preview-empty">{mainAsset ? "当前片段素材需重新关联" : "把素材加到主视频轨，这里预览"}</div>}
                        {overlayClips.map((clip) => {
                            const asset = clip.assetId ? project.assets.find((a) => a.id === clip.assetId) : null;
                            const url = asset ? urls[asset.id] : undefined;
                            if (!asset || !url) return null;
                            const t = transformAt(clip, Math.max(0, Math.min(clip.durationFrames, Math.round(playhead - clip.startFrame))), "overlay");
                            return (
                                <div key={clip.id} className={`evercut-pip${selected === clip.id ? " evercut-pip-selected" : ""}`}
                                    style={{ left: `${t.x * 100}%`, top: `${t.y * 100}%`, width: `${t.scale * 100}%`, opacity: t.opacity, filter: cssFilter(colorOf(clip)) }}
                                    onPointerDown={(e) => onPipPointer(e, clip, "move")}>
                                    {asset.kind === "image"
                                        ? <img src={url} alt="" draggable={false} />
                                        : <video data-overlay-clip={clip.id} src={url} playsInline preload="auto" />}
                                    <div className="evercut-pip-resize" onPointerDown={(e) => onPipPointer(e, clip, "resize")} />
                                </div>
                            );
                        })}
                        {/* 抖音安全区是竖版口径：横屏/方图隐藏，不套竖版框。 */}
                        {safeArea && project.settings.height > project.settings.width &&
                            <div className="evercut-safe-area"><span>抖音安全区</span></div>}
                        {mixClips.map((clip) => {
                            const asset = clip.assetId ? project.assets.find((a) => a.id === clip.assetId) : null;
                            const url = asset ? urls[asset.id] : undefined;
                            return url ? <audio key={clip.id} data-mix-clip={clip.id} src={url} preload="auto" /> : null;
                        })}
                        {activeSub?.text && (() => {
                            const tpl = TEXT_TEMPLATES[activeSub.textStyle?.template ?? "subtitle"];
                            const isTpl = activeSub.textStyle && activeSub.textStyle.template !== "subtitle";
                            return <div className="evercut-subtitle-preview" style={{
                                fontSize: project.subtitleStyle.fontSize * 0.55 * tpl.fontScale,
                                color: isTpl ? tpl.color : "#fff",
                                ...(isTpl ? { bottom: "auto", top: `${tpl.yRatio * 100}%`, transform: "translateY(-50%)",
                                    left: tpl.xRatio === 0.5 ? "6%" : tpl.xRatio > 0.5 ? "auto" : "4%",
                                    right: tpl.xRatio === 0.5 ? "6%" : tpl.xRatio > 0.5 ? "4%" : "auto",
                                    textAlign: tpl.xRatio === 0.5 ? "center" : tpl.xRatio > 0.5 ? "right" : "left",
                                    ...(tpl.box ? { background: "rgba(0,0,0,.45)", padding: "2px 10px", borderRadius: 6 } : {}) } : {}),
                            }}>{activeSub.text}</div>;
                        })()}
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
                            {(selKind === "main" || selKind === "overlay") && selAsset && (
                                <>
                                    <div className="evercut-panel-head" style={{ marginTop: 8 }}><span><Diamond size={14} /> 变换与关键帧</span></div>
                                    <label>缩放 {selTransform.scale.toFixed(2)}×
                                        <input type="range" min={selKind === "overlay" ? 0.05 : 0.3} max={selKind === "overlay" ? 1.5 : 3} step={0.01} value={selTransform.scale}
                                            onChange={(e) => setTransformProp(selClip, selKind, { scale: Number(e.target.value) })} /></label>
                                    <label>位置 X {selTransform.x.toFixed(2)} / Y {selTransform.y.toFixed(2)}
                                        <span className="evercut-row">
                                            <input type="range" min={-0.5} max={1} step={0.01} value={selTransform.x}
                                                onChange={(e) => setTransformProp(selClip, selKind, { x: Number(e.target.value) })} />
                                            <input type="range" min={-0.5} max={1} step={0.01} value={selTransform.y}
                                                onChange={(e) => setTransformProp(selClip, selKind, { y: Number(e.target.value) })} />
                                        </span></label>
                                    <label>不透明度 {Math.round(selTransform.opacity * 100)}%
                                        <input type="range" min={0} max={1} step={0.01} value={selTransform.opacity}
                                            onChange={(e) => setTransformProp(selClip, selKind, { opacity: Number(e.target.value) })} /></label>
                                    <span className="evercut-row">
                                        <button className={selKfAtPlayhead ? "evercut-on" : ""} onClick={addKeyframe}><Diamond size={13} /> 在播放头打点</button>
                                        {selKfAtPlayhead && <button onClick={deleteKeyframe}><X size={13} /> 删此点</button>}
                                        {selKfAtPlayhead && (
                                            <select title="到下一关键帧的缓动" value={selKfAtPlayhead.easing}
                                                onChange={(e) => patchClip(selClip.id, { keyframes: (selClip.keyframes ?? []).map((k) => k.frame === selLocalFrame ? { ...k, easing: e.target.value as never } : k) })}>
                                                <option value="linear">线性</option><option value="ease">平滑</option>
                                            </select>
                                        )}
                                    </span>
                                    {!!selClip.keyframes?.length && (
                                        <span className="evercut-kf-list">
                                            {[...selClip.keyframes].sort((a, b) => a.frame - b.frame).map((k) => (
                                                <button key={k.frame} className={k.frame === selLocalFrame ? "evercut-on" : ""}
                                                    onClick={() => setPlayhead(selClip.startFrame + k.frame)}>
                                                    <Diamond size={11} /> {fmtTime(selClip.startFrame + k.frame, fps)}
                                                </button>
                                            ))}
                                        </span>
                                    )}
                                    <div className="evercut-panel-head" style={{ marginTop: 8 }}><span><Palette size={14} /> 调色滤镜</span></div>
                                    <span className="evercut-preset-row">
                                        {Object.keys(COLOR_PRESETS).map((name) => (
                                            <button key={name} className={selColor.preset === name ? "evercut-on" : ""}
                                                onClick={() => setColor({ ...COLOR_PRESETS[name], lut: selColor.lut })}>{name}</button>
                                        ))}
                                    </span>
                                    <label>亮度 {Math.round(selColor.brightness * 100)}
                                        <input type="range" min={-0.5} max={0.5} step={0.01} value={selColor.brightness}
                                            onChange={(e) => setColor({ brightness: Number(e.target.value) })} /></label>
                                    <label>对比度 {Math.round(selColor.contrast * 100)}
                                        <input type="range" min={0.5} max={1.6} step={0.01} value={selColor.contrast}
                                            onChange={(e) => setColor({ contrast: Number(e.target.value) })} /></label>
                                    <label>饱和度 {Math.round(selColor.saturation * 100)}
                                        <input type="range" min={0} max={2} step={0.01} value={selColor.saturation}
                                            onChange={(e) => setColor({ saturation: Number(e.target.value) })} /></label>
                                    <label>色温 {selColor.temperature > 0 ? `暖 ${Math.round(selColor.temperature * 100)}` : selColor.temperature < 0 ? `冷 ${Math.round(-selColor.temperature * 100)}` : "中性"}
                                        <input type="range" min={-1} max={1} step={0.01} value={selColor.temperature}
                                            onChange={(e) => setColor({ temperature: Number(e.target.value) })} /></label>
                                    <label>锐化 {Math.round(selColor.sharpen * 100)}
                                        <input type="range" min={0} max={1} step={0.01} value={selColor.sharpen}
                                            onChange={(e) => setColor({ sharpen: Number(e.target.value) })} /></label>
                                    <span className="evercut-row">
                                        <button onClick={() => lutInputRef.current?.click()}><Upload size={13} /> 导入 LUT (.cube)</button>
                                        {selColor.lut && <button onClick={() => setColor({ lut: null })}><X size={13} /> {selColor.lut.name}</button>}
                                    </span>
                                </>
                            )}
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
                {dramaOpen && (
                <aside className="evercut-panel evercut-drama">
                    <div className="evercut-panel-head"><span><Clapperboard size={14} /> AI 短剧专属</span>
                        <button onClick={() => setDramaOpen(false)}><X size={13} /></button></div>
                    <div className="evercut-panel-head" style={{ marginTop: 4 }}>分镜对照</div>
                    <span className="evercut-row">
                        <button onClick={() => storyboardInputRef.current?.click()}><Upload size={13} /> 导入分镜表 JSON</button>
                        <button onClick={roughCut}>一键粗剪</button>
                    </span>
                    <div className="evercut-shot-list">
                        {storyboard.map((shot) => {
                            const actual = shotActual(shot);
                            const status = actual === 0 ? "缺镜" : actual > shot.durationSec + 0.5 ? "超时" : actual < shot.durationSec - 0.5 ? "偏短" : "正常";
                            return (
                                <div key={shot.id} className="evercut-shot-row">
                                    <button className="evercut-shot-main" title={shot.dialogue ?? ""}
                                        onClick={() => { const c = project.clips.find((x) => x.shotId === shot.id); if (c) { setPlayhead(c.startFrame); setSelected(c.id); } }}>
                                        <b>镜{shot.no}</b>{shot.shotSize ? ` ${shot.shotSize}` : ""} 计划 {shot.durationSec}s / 实际 {actual.toFixed(1)}s
                                        <span className={status === "正常" ? "evercut-ok" : "evercut-warn-text"}> {status}</span>
                                        {shot.dialogue ? <span className="evercut-muted"> 「{shot.dialogue}」</span> : null}
                                    </button>
                                    <button title="把选中片段绑定到此镜" disabled={!selClip}
                                        onClick={() => selClip && patchClip(selClip.id, { shotId: shot.id })}>绑定</button>
                                    <button title="删除此镜" onClick={() => commit({ ...project, storyboard: storyboard.filter((x) => x.id !== shot.id) })}><X size={12} /></button>
                                </div>
                            );
                        })}
                        {!storyboard.length && <div className="evercut-empty">还没有分镜表。导入 JSON（数组，含 no/durationSec/dialogue/shotSize）或在下面手动加镜。</div>}
                    </div>
                    <div className="evercut-shot-form">
                        <input placeholder="镜号" value={shotForm.no} onChange={(e) => setShotForm({ ...shotForm, no: e.target.value })} />
                        <input placeholder="时长s" type="number" value={shotForm.durationSec} onChange={(e) => setShotForm({ ...shotForm, durationSec: e.target.value })} />
                        <input placeholder="景别" value={shotForm.shotSize} onChange={(e) => setShotForm({ ...shotForm, shotSize: e.target.value })} />
                        <input placeholder="台词" value={shotForm.dialogue} onChange={(e) => setShotForm({ ...shotForm, dialogue: e.target.value })} />
                        <button onClick={addShot}><Plus size={13} /> 加镜</button>
                    </div>
                    <div className="evercut-panel-head" style={{ marginTop: 14 }}>可用区间与瑕疵</div>
                    {selAsset ? (
                        <div className="evercut-prop-list">
                            <span className="evercut-muted">{selAsset.name} · 播放头在素材 {fmtTime(selSourceFrame, fps)}
                                {selAsset.usableRange ? ` · 可用 ${fmtTime(selAsset.usableRange.inFrame, fps)}–${fmtTime(selAsset.usableRange.outFrame, fps)}` : " · 未标可用区间"}</span>
                            <span className="evercut-row">
                                <button onClick={() => setUsable("in")}>设可用入点</button>
                                <button onClick={() => setUsable("out")}>设可用出点</button>
                                {selAsset.usableRange && <button onClick={() => patchAsset(selAsset.id, { usableRange: null })}>清除</button>}
                            </span>
                            <span className="evercut-row">
                                <input placeholder="瑕疵备注（脸漂/手崩…）" value={defectNote} onChange={(e) => setDefectNote(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                                <button onClick={addDefect}><AlertTriangle size={13} /> 标瑕疵</button>
                            </span>
                            {(selAsset.defects ?? []).map((d) => (
                                <span key={d.id} className="evercut-row evercut-defect-row">
                                    <button onClick={() => selClip && setPlayhead(selClip.startFrame + (d.frame - selClip.sourceInFrame) / selClip.speed)}>
                                        {fmtTime(d.frame, fps)} {d.note}</button>
                                    <button onClick={() => patchAsset(selAsset.id, { defects: (selAsset.defects ?? []).filter((x) => x.id !== d.id) })}><X size={12} /></button>
                                </span>
                            ))}
                        </div>
                    ) : <div className="evercut-empty">选中时间线上的视频片段后，在播放头处标可用区间与瑕疵点。</div>}
                    <div className="evercut-panel-head" style={{ marginTop: 14 }}>字卡模板</div>
                    <span className="evercut-preset-row">
                        {(Object.keys(TEXT_TEMPLATES) as TextTemplate[]).filter((t) => t !== "subtitle").map((t) => (
                            <button key={t} onClick={() => addTextTemplate(t)}>{TEXT_TEMPLATES[t].label}</button>
                        ))}
                    </span>
                    <div className="evercut-panel-head" style={{ marginTop: 14 }}>连续性与发布质检</div>
                    <button className="evercut-wide" onClick={() => void openContinuity(0, {})}>首尾帧连续性检查</button>
                    <div className="evercut-qc-list">
                        {qcItems.map((q, i) => (
                            <div key={i} className="evercut-qc-row">
                                {q.ok ? <CheckCircle2 size={14} className="evercut-ok" /> : <AlertTriangle size={14} className="evercut-warn-text" />}
                                <span>{q.label}</span>
                            </div>
                        ))}
                    </div>
                </aside>
                )}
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
                                                <span className="evercut-clip-label">{clip.shotId ? `镜${storyboard.find((x) => x.id === clip.shotId)?.no ?? "?"} · ` : ""}{clip.text || asset?.name || "片段"}{clipDefects(clip).length ? " ⚠" : ""}</span>
                                                {clipDefects(clip).map((d) => (
                                                    <span key={d.id} className="evercut-defect-tick" title={`瑕疵 ${d.note}`}
                                                        style={{ left: ((d.frame - clip.sourceInFrame) / clip.speed) * pxPerFrame }} />
                                                ))}
                                                <span className="evercut-clip-dur">{(clip.durationFrames / fps).toFixed(1)}s</span>
                                                {(clip.keyframes ?? []).map((k) => (
                                                    <span key={k.frame} className="evercut-kf-diamond" title={`关键帧 ${fmtTime(clip.startFrame + k.frame, fps)}`}
                                                        style={{ left: k.frame * pxPerFrame }}
                                                        onPointerDown={(e) => { e.stopPropagation(); setSelected(clip.id); setPlayhead(clip.startFrame + k.frame); }} />
                                                ))}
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
                    <h3>导出 MP4</h3>
                    <p>画幅 {ratioLabel(project.settings.width, project.settings.height)} {project.settings.width}×{project.settings.height} · 时长 {fmtTime(total, fps)}。
                    {renderHealth === null ? " 正在检测本机 FFmpeg…"
                        : renderHealth.ffmpeg ? ` 本机 FFmpeg 可用${renderHealth.nvenc ? "，NVENC 硬件编码优先" : "，软件编码 x264"}。`
                        : " 未检测到本机 FFmpeg：请安装 FFmpeg 并加入 PATH 后重启 Everboard（纯 Web 模式不能导出）。"}</p>
                    <div className="evercut-prop-list">
                        <label>画质
                            <select value={exportQuality} onChange={(e) => setExportQuality(e.target.value as never)}>
                                <option value="douyin">发布（推荐）</option><option value="master">母版</option><option value="draft">草稿（快）</option>
                            </select></label>
                        <label className="evercut-row-check"><input type="checkbox" checked={exportLoudness} onChange={(e) => setExportLoudness(e.target.checked)} /> 响度标准化 -14 LUFS</label>
                        <label className="evercut-row-check"><input type="checkbox" checked={exportDuck} onChange={(e) => setExportDuck(e.target.checked)} /> BGM 自动压低（配音在场时）</label>
                    </div>
                    <div className="evercut-qc-list">
                        <div className="evercut-muted"><ListChecks size={13} /> 发布质检</div>
                        {qcItems.map((q, i) => (
                            <div key={i} className="evercut-qc-row">
                                {q.ok ? <CheckCircle2 size={14} className="evercut-ok" /> : <AlertTriangle size={14} className="evercut-warn-text" />}
                                <span>{q.label}</span>
                            </div>
                        ))}
                    </div>
                    {exportState.phase !== "idle" && (
                        <div>
                            <div className="evercut-muted">{exportState.phase}{exportState.encoder ? ` · ${exportState.encoder}` : ""} {Math.round(exportState.progress * 100)}%</div>
                            <div className="evercut-progress"><div style={{ width: `${exportState.progress * 100}%` }} /></div>
                            {exportState.error && <div className="evercut-warn">{exportState.error}</div>}
                        </div>
                    )}
                    <div className="evercut-row evercut-end">
                        <button onClick={() => { downloadJson(project); setNotice("工程文件已下载"); }}>
                            <Download size={15} /> 下载 .evercut 工程
                        </button>
                        <button onClick={() => setExportOpen(false)}>关闭</button>
                        {exportState.phase === "完成" && exportState.jobId
                            ? <a className="evercut-primary evercut-download" href={`/api/evercut/render/${exportState.jobId}/file`} download={`${project.name || "evercut"}.mp4`}>
                                <Download size={15} /> 下载成片 MP4</a>
                            : <button className="evercut-primary" disabled={!renderHealth?.ffmpeg || ["准备素材", "上传素材", "渲染中"].includes(exportState.phase)}
                                onClick={() => void doExport()}>
                                <Download size={15} /> 开始导出</button>}
                    </div>
                </div></div>
            )}
            {continuity && (() => {
                const main = project.clips.filter((c) => c.trackId === "track_main").sort((a, b) => a.startFrame - b.startFrame);
                const a = main[continuity.pair], b = main[continuity.pair + 1];
                const nameOf = (c?: Clip) => c?.assetId ? project.assets.find((x) => x.id === c.assetId)?.name ?? "片段" : "片段";
                return (
                <div className="evercut-modal-mask"><div className="evercut-modal evercut-modal-wide">
                    <h3>首尾帧连续性检查（接点 {continuity.pair + 1} / {main.length - 1}）</h3>
                    <p>左：上一片段尾帧（{nameOf(a)}）· 右：下一片段首帧（{nameOf(b)}）。人工看站位、持物手、造型、光向是否衔接，不做 AI 判定。</p>
                    <div className="evercut-continuity">
                        <figure>{continuity.tail ? <img src={continuity.tail} alt="尾帧" /> : <div className="evercut-empty">抽帧失败</div>}<figcaption>尾帧</figcaption></figure>
                        <figure>{continuity.head ? <img src={continuity.head} alt="首帧" /> : <div className="evercut-empty">抽帧失败</div>}<figcaption>首帧</figcaption></figure>
                    </div>
                    <label className="evercut-row-check">
                        <input type="checkbox" checked={!!continuity.checked[continuity.pair]}
                            onChange={(e) => setContinuity({ ...continuity, checked: { ...continuity.checked, [continuity.pair]: e.target.checked } })} />
                        此接点已人工确认衔接
                    </label>
                    <div className="evercut-row evercut-end">
                        <button disabled={continuity.pair === 0} onClick={() => void openContinuity(continuity.pair - 1, continuity.checked)}>上一接点</button>
                        <button disabled={continuity.pair >= main.length - 2} onClick={() => void openContinuity(continuity.pair + 1, continuity.checked)}>下一接点</button>
                        <button className="evercut-primary" onClick={() => setContinuity(null)}>关闭</button>
                    </div>
                </div></div>
                );
            })()}
        </div>
    );
}

export const editorPage: PluginPage = {
    id: "evercut:editor",
    title: "剪辑工作室",
    icon: <Scissors size={16} />,
    navigation: true,
    immersiveWhen: "project",
    Content: Editor,
};
