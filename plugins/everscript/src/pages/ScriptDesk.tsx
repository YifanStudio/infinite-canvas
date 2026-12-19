// EverScript 剧本台页面：集/场/镜管理、审阅门与定版锁、资产引用、看板、
// 右侧对话栏直连本机队列服务（127.0.0.1:18741，Cooper hook 轮询回复）。
import { useCallback, useEffect, useMemo, useRef, useState} from "react";
import { BookOpenText, Check, ChevronRight, Copy, Download, Lock, Plus, Send, Trash2, Upload, X} from "lucide-react";
import type { PluginPage, PluginPageProps} from "@infinite-canvas/plugin-sdk";
import {
ASSET_KIND_LABEL, PROMPT_KINDS, STATUS_LABEL, allShots, assetById, createProject, exportMarkdown,
importMarkdown, latestPrompt, logHistory, newEpisode, newScene, newShot, now, refCount,
sampleProject, uid, unfinalizedRefs, validateProject,
type Asset, type AssetKind, type PromptKind, type ScriptProject, type Shot, type Status,
} from "../core/model";

export const SCRIPT_DOMAIN = "script";
const AUTOSAVE_KEY = "everscript:project";
const QUEUE = "http://127.0.0.1:18741";
type Tab = "script" | "shots" | "assets" | "board";
type AssetSort = "refs" | "status" | "recent";
const ASSET_SORT_LABEL: Record<AssetSort, string> = { refs: "常用", status: "状态", recent: "最近修改" };
const STATUS_RANK: Record<Status, number> = { review: 0, draft: 1, locked: 2, void: 3 };
interface ChatMsg { id: string; role: string; text: string; context?: string; ts: number; handled?: boolean}

const badgeCls = (s: Status) => `es-badge${s === "review"? " es-review": s === "locked"? " es-locked": s === "void"? " es-warn": ""}`;
function download(name: string, text: string, type = "text/plain;charset=utf-8") {
const url = URL.createObjectURL(new Blob([text], { type}));
const a = document.createElement("a"); a.href = url; a.download = name; a.click();
setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function ScriptDesk({ ctx}: PluginPageProps) {
const [project, setProject] = useState<ScriptProject>(() => createProject("未命名项目"));
const [loaded, setLoaded] = useState(false);
const [epId, setEpId] = useState<string | null>(null);
const [expandedEpId, setExpandedEpId] = useState<string | null>(null);
const [assetSort, setAssetSort] = useState<AssetSort>(() => {
try { const v = localStorage.getItem("everscript:asset-sort"); return v === "status" || v === "recent"? v: "refs";}
catch { return "refs";}
});
const [sceneId, setSceneId] = useState<string | null>(null);
const [shotId, setShotId] = useState<string | null>(null);
const [assetId, setAssetId] = useState<string | null>(null);
const [tab, setTab] = useState<Tab>("shots");
const [promptKind, setPromptKind] = useState<PromptKind>("firstFrame");
const [promptDraft, setPromptDraft] = useState("");
const [notice, setNotice] = useState("");
const [chat, setChat] = useState<ChatMsg[]>([]);
const [chatOnline, setChatOnline] = useState<boolean | null>(null);
const [chatInput, setChatInput] = useState("");
const [candLabel, setCandLabel] = useState("");
const importRef = useRef<HTMLInputElement>(null);
const chatLogRef = useRef<HTMLDivElement>(null);
const projectDataOk = useRef<boolean | null>(null);
const projectRef = useRef(project); projectRef.current = project;

useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 4000); return () => clearTimeout(t);}, [notice]);

// ---- 加载：优先 projectData（随画布项目），无作用域回退插件 storage ----
useEffect(() => {
let cancelled = false;
void (async () => {
let initial: ScriptProject | null = null;
try {
const snap = await ctx.projectData.read<ScriptProject>(SCRIPT_DOMAIN);
projectDataOk.current = true;
initial = validateProject(snap?.value);
} catch { projectDataOk.current = false;}
if (!initial) initial = validateProject(await ctx.storage.get(AUTOSAVE_KEY).catch(() => null));
if (cancelled) return;
const p = initial?? createProject("未命名项目");
setProject(p); setLoaded(true);
const ep = p.episodes[0]; const scene = ep?.scenes.find((s) => s.shots.length)?? ep?.scenes[0];
setEpId(ep?.id?? null); setExpandedEpId(ep?.id?? null); setSceneId(scene?.id?? null); setShotId(scene?.shots[0]?.id?? null);
})();
return () => { cancelled = true;};
// 只挂载时跑一次
// eslint-disable-next-line react-hooks/exhaustive-deps
}, []);

const persist = useCallback(async (p: ScriptProject) => {
await ctx.storage.set(AUTOSAVE_KEY, p).catch(() => {});
if (projectDataOk.current!== false) {
try { await ctx.projectData.save(SCRIPT_DOMAIN, p, [], []); projectDataOk.current = true;}
catch { projectDataOk.current = false;}
}
}, [ctx]);
useEffect(() => {
if (!loaded) return;
const t = setTimeout(() => void persist(project), 600);
return () => clearTimeout(t);
}, [project, loaded, persist]);

/** 所有修改走这里：克隆后改，统一更新时间。 */
const mutate = useCallback((fn: (p: ScriptProject) => void, history?: string) => {
const p: ScriptProject = JSON.parse(JSON.stringify(projectRef.current));
fn(p); p.updatedAt = now();
if (history) logHistory(p, history);
setProject(p);
return p;
}, []);

const ep = project.episodes.find((e) => e.id === epId)?? project.episodes[0];
const scene = ep?.scenes.find((s) => s.id === sceneId)?? ep?.scenes[0];
const shot = scene?.shots.find((s) => s.id === shotId)?? scene?.shots[0];
const asset = project.assets.find((a) => a.id === assetId)?? null;
const shotsAll = useMemo(() => allShots(project), [project]);
const pendingCount = shotsAll.filter(({ shot: s}) => s.status === "review").length
+ project.assets.filter((a) => a.status === "review").length
+ project.pendingDrafts.filter((d) => d.state === "pending").length;
const contextLabel = ep && scene
? `第${ep.no}集 ${scene.no} ${scene.title}${shot? ` 镜${shot.no}`: ""}`: "未选集/场";

const selectEpScene = (eId: string, sId?: string) => {
const e = project.episodes.find((x) => x.id === eId);
const s = e?.scenes.find((x) => x.id === sId)?? e?.scenes[0];
setEpId(eId); setExpandedEpId(eId); setSceneId(s?.id?? null); setShotId(s?.shots[0]?.id?? null); setAssetId(null);
};
// 集目录手风琴：点集行展开并选中，再点同一集只收起场列表，当前集/场/镜上下文保留不动。
const toggleEp = (eId: string) => {
if (expandedEpId === eId) { setExpandedEpId(null); return;}
if (ep?.id === eId) { setExpandedEpId(eId); return;}
selectEpScene(eId);
};
const changeAssetSort = (mode: AssetSort) => {
setAssetSort(mode);
try { localStorage.setItem("everscript:asset-sort", mode);} catch { /* 偏好不可写时只影响下次打开 */}
};
const sortedAssets = (kind: AssetKind) => project.assets.filter((a) => a.kind === kind).sort((a, b) =>
assetSort === "refs"? refCount(project, b.id) - refCount(project, a.id) || b.updatedAt.localeCompare(a.updatedAt)
: assetSort === "status"? STATUS_RANK[a.status] - STATUS_RANK[b.status] || refCount(project, b.id) - refCount(project, a.id)
: b.updatedAt.localeCompare(a.updatedAt));

// ---- 对话栏：轮询本机队列 /thread，发送 POST /send 带当前镜上下文 ----
const refreshChat = useCallback(async () => {
try {
const r = await fetch(`${QUEUE}/thread`, { signal: AbortSignal.timeout(3000)});
if (!r.ok) throw new Error(String(r.status));
setChat(await r.json()); setChatOnline(true);
} catch { setChatOnline(false);}
}, []);
useEffect(() => { const el = chatLogRef.current; if (el) el.scrollTop = el.scrollHeight; }, [chat]);
useEffect(() => {
void refreshChat();
const t = setInterval(() => void refreshChat(), 2500);
return () => clearInterval(t);
}, [refreshChat]);
const sendChat = async () => {
const text = chatInput.trim(); if (!text) return;
try {
const r = await fetch(`${QUEUE}/send`, { method: "POST", headers: { "Content-Type": "application/json"},
body: JSON.stringify({ text, context: contextLabel})});
if (!r.ok) throw new Error(String(r.status));
setChatInput(""); setChatOnline(true); void refreshChat();
setNotice("已发送，Cooper 回复会落进对话栏（约十几秒）");
} catch { setChatOnline(false); setNotice("队列服务离线，消息没发出去");}
};

// ---- 镜操作 ----
const patchShot = (patch: Partial<Shot>, history?: string) => {
if (!ep ||!scene ||!shot) return;
mutate((p) => {
const s = p.episodes.find((e) => e.id === ep.id)?.scenes.find((x) => x.id === scene.id)
?.shots.find((x) => x.id === shot.id);
if (s) Object.assign(s, patch);
}, history);
};
const addEpisode = () => {
const e = newEpisode(String(project.episodes.length + 1));
mutate((p) => { p.episodes.push(e);}, `新建第 ${e.no} 集`);
setEpId(e.id); setExpandedEpId(e.id); setSceneId(e.scenes[0].id); setShotId(null);
};
const addScene = () => {
if (!ep) return;
const s = newScene(`${ep.no}-${ep.scenes.length + 1}`);
mutate((p) => { p.episodes.find((e) => e.id === ep.id)?.scenes.push(s);}, `新建场 ${s.no}`);
setSceneId(s.id); setShotId(null);
};
const addShot = () => {
if (!ep ||!scene) return;
const s = newShot(String(shotsAll.length + 1).padStart(2, "0"));
mutate((p) => {
p.episodes.find((e) => e.id === ep.id)?.scenes.find((x) => x.id === scene.id)?.shots.push(s);
}, `场 ${scene.no} 加镜 ${s.no}`);
setShotId(s.id); setTab("shots");
};
const savePromptVersion = () => {
if (!shot ||!promptDraft.trim()) return;
const versions = shot.prompts[promptKind];
const v = { id: uid(), version: (versions[versions.length - 1]?.version?? 0) + 1,
text: promptDraft.trim(), author: "Liu 手写", status: "draft" as Status, createdAt: now()};
patchShot({ prompts: {...shot.prompts, [promptKind]: [...versions, v]}},
`镜 ${shot.no} ${PROMPT_KINDS.find((k) => k.kind === promptKind)?.label}提示词 v${v.version}`);
setPromptDraft(""); setNotice(`已存为 v${v.version}（草稿，送审后待拍板）`);
};
const setPromptStatus = (versionId: string, status: Status) => {
if (!shot) return;
const list = shot.prompts[promptKind].map((v) => v.id === versionId? {...v, status}: v);
patchShot({ prompts: {...shot.prompts, [promptKind]: list}},
`镜 ${shot.no} 提示词${STATUS_LABEL[status]}`);
};
const copyPromptPack = async () => {
if (!shot) return;
const refs = shot.assetRefs.map((id) => assetById(project, id)).filter(Boolean) as Asset[];
const pack = [`${shot.shotSize} · ${shot.camera} · ${shot.durationSec} 秒`,
`动作：${shot.action}`, shot.dialogue? `台词：${shot.dialogue}`: "",
`引用资产：${refs.map((a) => `${a.name}（${STATUS_LABEL[a.status]}）`).join("、") || "无"}`,
...PROMPT_KINDS.map(({ kind, label}) => {
const v = latestPrompt(shot, kind);
return v? `${label} v${v.version}：${v.text}`: "";
})].filter(Boolean).join("\n");
try { await navigator.clipboard.writeText(pack); setNotice("提示词包已复制，可去外部平台生成后回填候选");}
catch { setNotice("复制失败，浏览器没给剪贴板权限");}
};

// ---- 资产操作：改资产 → 引用镜标需复核 ----
const patchAsset = (patch: Partial<Asset>, history?: string) => {
if (!asset) return;
mutate((p) => {
const a = p.assets.find((x) => x.id === asset.id);
if (!a) return;
Object.assign(a, patch, { updatedAt: now()});
for (const { shot: s} of allShots(p))
if (s.assetRefs.includes(a.id) && s.status === "locked") s.needsReview = true;
}, history);
};
const addAsset = (kind: AssetKind) => {
const a: Asset = { id: uid(), kind, name: `新${ASSET_KIND_LABEL[kind]}`, status: "draft",
summary: "", detail: "", updatedAt: now()};
mutate((p) => { p.assets.push(a);}, `新建资产 ${a.name}`);
setAssetId(a.id); setTab("assets");
};

// ---- 导入导出 ----
const onImportFile = async (file: File) => {
const text = await file.text();
let p: ScriptProject | null = null;
if (file.name.endsWith(".json") || file.name.endsWith(".everscript")) {
try { p = validateProject(JSON.parse(text));} catch { p = null;}
if (!p) { setNotice("JSON 工程包解析失败，没导入"); return;}
} else p = importMarkdown(text);
setProject(p);
const e = p.episodes[0]; const s = e?.scenes.find((x) => x.shots.length)?? e?.scenes[0];
setEpId(e?.id?? null); setExpandedEpId(e?.id?? null); setSceneId(s?.id?? null); setShotId(s?.shots[0]?.id?? null);
setNotice(`已导入《${p.name}》：${p.episodes.length} 集`);
};
const loadSample = () => {
const p = sampleProject();
setProject(p);
const e = p.episodes[0]; const s = e.scenes[2];
setEpId(e.id); setExpandedEpId(e.id); setSceneId(s.id); setShotId(s.shots[1].id); setTab("shots");
setNotice("示例已载入（仅演示，不代表大纲/武器定版）");
};

    const stages: { label: string; sub: string; state: string; gate?: boolean }[] = [
        { label: "前提", sub: project.assets.some((a) => a.kind === "rule" && a.status === "locked") ? "已批准" : "待定", state: "es-done" },
        { label: "剧本", sub: ep ? `第 ${ep.no} 集` : "未开", state: "es-now", gate: true },
        { label: "资产", sub: `${project.assets.length} 份正本`, state: "" },
        { label: "分镜", sub: `${shotsAll.length} 镜`, state: "", gate: true },
        { label: "提示词", sub: "首帧 / 视频", state: "" },
        { label: "生成", sub: "画布节点 · V3", state: "" },
        { label: "剪辑", sub: "EverCut · V3", state: "" },
    ];
    const boardCols: { title: string; items: { key: string; title: string; meta: string; go: () => void }[] }[] = [
        { title: "草稿", items: shotsAll.filter(({ shot: s }) => s.status === "draft").map(({ ep: e, scene: sc, shot: s }) => ({
            key: s.id, title: `镜 ${s.no} ${s.action.slice(0, 18)}`, meta: `第${e.no}集 ${sc.no}`,
            go: () => { selectEpScene(e.id, sc.id); setShotId(s.id); setTab("shots"); } })) },
        { title: "待我审", items: [
            ...shotsAll.filter(({ shot: s }) => s.status === "review").map(({ ep: e, scene: sc, shot: s }) => ({
                key: s.id, title: `镜 ${s.no} ${s.action.slice(0, 18)}`, meta: `第${e.no}集 ${sc.no} · 待审`,
                go: () => { selectEpScene(e.id, sc.id); setShotId(s.id); setTab("shots"); } })),
            ...project.assets.filter((a) => a.status === "review").map((a) => ({
                key: a.id, title: `${a.name}定版`, meta: `${ASSET_KIND_LABEL[a.kind]} · 被引用 ${refCount(project, a.id)} 镜`,
                go: () => { setAssetId(a.id); setTab("assets"); } })),
            ...project.pendingDrafts.filter((d) => d.state === "pending").map((d) => ({
                key: d.id, title: `${d.author} 待审对照稿`, meta: d.context, go: () => setTab("board") })),
        ] },
        { title: "已定版", items: [
            ...shotsAll.filter(({ shot: s }) => s.status === "locked").map(({ ep: e, scene: sc, shot: s }) => ({
                key: s.id, title: `镜 ${s.no} ${s.action.slice(0, 18)}`, meta: `第${e.no}集 ${sc.no}${s.needsReview ? " · 需复核" : ""}`,
                go: () => { selectEpScene(e.id, sc.id); setShotId(s.id); setTab("shots"); } })),
            ...project.assets.filter((a) => a.status === "locked").map((a) => ({
                key: a.id, title: a.name, meta: ASSET_KIND_LABEL[a.kind], go: () => { setAssetId(a.id); setTab("assets"); } })),
        ] },
        { title: "已送剪辑", items: shotsAll.filter(({ shot: s }) => s.sentToEdit).map(({ ep: e, scene: sc, shot: s }) => ({
            key: s.id, title: `镜 ${s.no}`, meta: `第${e.no}集 ${sc.no}`,
            go: () => { selectEpScene(e.id, sc.id); setShotId(s.id); setTab("shots"); } })) },
    ];

    const lastMsg = chat[chat.length - 1];
    const awaiting = chatOnline === true && lastMsg?.role === "user";
    const awaitingLong = awaiting && Date.now() / 1000 - lastMsg.ts > 60;

    return (
        <div className="everscript-root">
            <header className="es-topbar">
                <div className="es-brand">EverScript <span>剧本台</span></div>
                <input className="es-proj-name" value={project.name} aria-label="项目名"
                    onChange={(e) => mutate((p) => { p.name = e.target.value; })} />
                {ep && <span className={badgeCls(ep.status)}>第 {ep.no} 集《{ep.title}》{STATUS_LABEL[ep.status]}</span>}
                <div className="es-spacer" />
                <div className="es-conn"><span className={`es-dot${chatOnline ? "" : " es-off"}`} />
                    Cooper {chatOnline === null ? "连接中…" : chatOnline ? "已连接" : "队列离线"}</div>
                <button onClick={loadSample}>载入示例</button>
                <button onClick={() => importRef.current?.click()}><Upload size={13} />导入</button>
                <input ref={importRef} type="file" accept=".md,.markdown,.json,.everscript" className="es-hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); e.target.value = ""; }} />
                <button onClick={() => download(`${project.name}.md`, exportMarkdown(project), "text/markdown;charset=utf-8")}>
                    <Download size={13} />导出 MD</button>
                <button onClick={() => download(`${project.name}.everscript.json`, JSON.stringify(project, null, 2), "application/json")}>
                    导出工程</button>
                <button className="es-primary" disabled={!ep || ep.status === "locked"}
                    onClick={() => { mutate((p) => { const e = p.episodes.find((x) => x.id === ep?.id); if (e) e.status = "review"; }, `第 ${ep?.no} 集送审`); setNotice("本集已送审，等你拍板"); }}>
                    送审</button>
            </header>

            <nav className="es-pipeline" aria-label="生产主线">
                {stages.map((st, i) => (
                    <span key={st.label} style={{ display: "contents" }}>
                        {i > 0 && <div className="es-link" />}
                        <div className={`es-stage ${st.state}`}>
                            <span className="es-node">{st.state === "es-done" ? <Check size={12} /> : i + 1}</span>
                            <span><span className="es-lbl">{st.label}</span> <span className="es-sub">{st.sub}</span></span>
                        </div>
                        {st.gate && <span className="es-gate">审阅门</span>}
                    </span>
                ))}
                <div className="es-tabs">
                    {([["script", "剧本"], ["shots", "分镜"], ["assets", "资产"], ["board", "制片看板"]] as [Tab, string][]).map(([t, label]) => (
                        <button key={t} className={`es-tab${tab === t ? " es-active" : ""}`} onClick={() => setTab(t)}>
                            {label}{t === "shots" && <span className="es-cnt">{scene?.shots.length ?? 0} 镜</span>}
                            {t === "assets" && <span className="es-cnt">{project.assets.length}</span>}
                        </button>
                    ))}
                    {tab === "shots" && scene && <button onClick={addShot}><Plus size={13} />加镜</button>}
                    {tab === "assets" && (Object.keys(ASSET_KIND_LABEL) as AssetKind[]).map((k) => (
                        <button key={k} onClick={() => addAsset(k)}><Plus size={12} />{ASSET_KIND_LABEL[k].split(" ")[0]}</button>
                    ))}
                </div>
            </nav>

            <div className="es-main">
                <aside className="es-left">
                    <div className="es-sec">集 / 场<button onClick={addEpisode}><Plus size={11} />加集</button></div>
                    <div className="es-eps">
                    {project.episodes.map((e) => {
                        const expanded = expandedEpId === e.id;
                        return (
                        <div key={e.id}>
                            <div className={`es-ep${ep?.id === e.id ? " es-active" : ""}`} role="button" tabIndex={0}
                                aria-expanded={expanded} title={`第 ${e.no} 集《${e.title}》`}
                                onClick={() => toggleEp(e.id)}
                                onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleEp(e.id); } }}>
                                <div className="es-t">
                                    <ChevronRight size={13} className={`es-chev${expanded ? " es-open" : ""}`} />
                                    <span className="es-tt">第 {e.no} 集《{e.title}》</span>
                                    <span className={badgeCls(e.status)}>{STATUS_LABEL[e.status]}</span>
                                </div>
                                <div className="es-meta">{project.arcs.find((a) => a.id === e.arcId)?.title ?? "未分篇"} · {e.scenes.reduce((n, s) => n + s.shots.length, 0)} 镜</div>
                            </div>
                            <div className={`es-scenes${expanded ? " es-open" : ""}`} aria-hidden={!expanded}>
                                <div className="es-scenes-in">
                                {e.scenes.map((s) => (
                                    <div key={s.id} className={`es-scene${ep?.id === e.id && scene?.id === s.id ? " es-active" : ""}`}
                                        title={`${s.no} ${s.title}`}
                                        onClick={() => selectEpScene(e.id, s.id)}>
                                        <span className="es-st"><span className="es-n">{s.no}</span> {s.title}</span>
                                        <span className={badgeCls(s.status)}>{STATUS_LABEL[s.status]}</span>
                                    </div>
                                ))}
                                </div>
                            </div>
                        </div>
                        );
                    })}
                    {ep && <button style={{ margin: "6px 8px" }} onClick={addScene}><Plus size={12} />加场</button>}
                    </div>
                    <details className="es-fold">
                        <summary>资产 {project.assets.length} · 待拍板 <b className="es-gold">{pendingCount}</b>
                            {shotsAll.some(({ shot: s }) => s.needsReview) &&
                                <> · 需复核 <b className="es-gold">{shotsAll.filter(({ shot: s }) => s.needsReview).length}</b></>}
                        </summary>
                        <div className="es-sec" style={{ paddingTop: 10 }}>资产库（引用，不复制）</div>
                        {(Object.keys(ASSET_KIND_LABEL) as AssetKind[]).map((k) => (
                            <div className="es-arow" key={k}><span>{ASSET_KIND_LABEL[k]}</span>
                                <b>{project.assets.filter((a) => a.kind === k).length}</b></div>
                        ))}
                        <div className="es-sec" style={{ paddingTop: 10 }}>待我拍板</div>
                        <div className="es-arow"><span>待审镜 / 资产 / 对照稿</span><b className="es-gold">{pendingCount}</b></div>
                        <div className="es-arow"><span>需复核镜</span>
                            <b className="es-gold">{shotsAll.filter(({ shot: s }) => s.needsReview).length}</b></div>
                        {project.history.length > 0 && <>
                            <div className="es-sec" style={{ paddingTop: 10 }}>最近变更</div>
                            {project.history.slice(0, 6).map((h, i) => (
                                <div className="es-arow" key={i}><span>{h.what}</span></div>))}
                        </>}
                    </details>
                </aside>

                <section className="es-center">
                    <div className="es-work">
                        {!loaded && <div className="es-empty">加载中…</div>}
                        {loaded && !ep && <div className="es-empty">还没有集。点左上「加集」，或「载入示例」看《归途》第 1 集示例，或导入 Markdown 大纲。</div>}

                        {tab === "script" && ep && scene && (
                            <div className="es-script">
                                <div className="es-slug">{scene.no} {scene.title}</div>
                                <textarea rows={14} value={scene.script} placeholder="这一场的剧本正文。选中一句去右侧对话栏让 Cooper 改，结果先进待审对照，不覆盖原文。"
                                    onChange={(e) => mutate((p) => {
                                        const s = p.episodes.find((x) => x.id === ep.id)?.scenes.find((x) => x.id === scene.id);
                                        if (s) s.script = e.target.value;
                                    })} />
                                <p className="es-note">场状态：{STATUS_LABEL[scene.status]}。剧本改动只标下游镜需复核，不静默覆盖已定版分镜。</p>
                                <div className="es-row">
                                    <button onClick={() => mutate((p) => {
                                        const s = p.episodes.find((x) => x.id === ep.id)?.scenes.find((x) => x.id === scene.id);
                                        if (s) { s.status = "review"; s.shots.forEach((sh) => { if (sh.status === "locked") sh.needsReview = true; }); }
                                    }, `场 ${scene.no} 剧本送审`)}>本场送审</button>
                                </div>
                            </div>
                        )}

                        {tab === "shots" && scene && (
                            scene.shots.length === 0
                                ? <div className="es-empty">这一场还没有镜。点右上「加镜」手工拆，或在右侧对话栏让 Cooper 拆（结果先进待审）。</div>
                                : scene.shots.map((s) => {
                                    const miss = unfinalizedRefs(project, s);
                                    const sel = s.candidates.find((c) => c.selected);
                                    return (
                                        <article key={s.id} className={`es-shot${shot?.id === s.id ? " es-sel" : ""}${s.status === "locked" ? " es-locked" : ""}`}
                                            onClick={() => { setShotId(s.id); setAssetId(null); }}>
                                            <div className="es-thumb"><span className="es-cap">{sel ? `已入选：${sel.label}` : "首帧待生成"}</span></div>
                                            <div className="es-shot-body">
                                                <div className="es-shot-head">
                                                    <span className="es-shot-no">镜 {s.no}</span>
                                                    <span className="es-spec">{s.shotSize} · {s.camera} · {s.durationSec} 秒</span>
                                                    <span className={badgeCls(s.status)}>{STATUS_LABEL[s.status]}</span>
                                                    {s.needsReview && <span className="es-badge es-warn">需复核</span>}
                                                    {s.sentToEdit && <span className="es-badge es-locked">已送剪辑</span>}
                                                </div>
                                                <p className="es-act">{s.action || "（动作未填）"}</p>
                                                {s.dialogue && <p className="es-line">{s.dialogue}</p>}
                                                <div className="es-chips">
                                                    {s.assetRefs.map((id) => {
                                                        const a = assetById(project, id);
                                                        if (!a) return <span key={id} className="es-chip es-miss">引用已失效</span>;
                                                        return <span key={id} className={`es-chip${a.status !== "locked" ? " es-miss" : ""}`}>
                                                            {ASSET_KIND_LABEL[a.kind].split(" ")[0]} <b>{a.name}</b>{a.status !== "locked" ? ` · ${STATUS_LABEL[a.status]}未定版` : ""}</span>;
                                                    })}
                                                    {miss.length > 0 && <span className="es-chip es-miss">审阅门：{miss.map((a) => a.name).join("、")}未定版，下游不可定版</span>}
                                                </div>
                                            </div>
                                        </article>
                                    );
                                })
                        )}

                        {tab === "assets" && (
                            project.assets.length === 0
                                ? <div className="es-empty">资产库为空。人物先小传/妆造卡、后生成，设计在前。用右上按钮建正本，镜里只引用。</div>
                                : <>
                                    <div className="es-sortbar">
                                        <span>排序</span>
                                        {(Object.keys(ASSET_SORT_LABEL) as AssetSort[]).map((mode) => (
                                            <button key={mode} className={assetSort === mode ? "es-on" : ""}
                                                aria-pressed={assetSort === mode}
                                                onClick={() => changeAssetSort(mode)}>{ASSET_SORT_LABEL[mode]}</button>
                                        ))}
                                    </div>
                                    {(Object.keys(ASSET_KIND_LABEL) as AssetKind[])
                                        .filter((kind) => project.assets.some((a) => a.kind === kind))
                                        .map((kind) => (
                                        <section key={kind} className="es-agroup">
                                            <h4 className="es-agroup-h">{ASSET_KIND_LABEL[kind]}
                                                <span>{project.assets.filter((a) => a.kind === kind).length}</span></h4>
                                            <div className="es-grid">{sortedAssets(kind).map((a) => (
                                                <div key={a.id} className={`es-acard${asset?.id === a.id ? " es-sel" : ""}`}
                                                    onClick={() => setAssetId(a.id)}>
                                                    <div className="es-face">{a.source?.storageKey ? `正本图 ${a.source.storageKey}` : `${ASSET_KIND_LABEL[a.kind]}正本（未挂图）`}</div>
                                                    <h4 title={a.name}>{a.name}</h4>
                                                    <p className="es-meta2">{a.summary || "（摘要未填）"}</p>
                                                    <div className="es-foot">
                                                        <span className={badgeCls(a.status)}>{STATUS_LABEL[a.status]}</span>
                                                        <span className="es-meta2">被引用 {refCount(project, a.id)} 镜</span>
                                                    </div>
                                                </div>))}</div>
                                        </section>
                                    ))}
                                </>
                        )}

                        {tab === "board" && (
                            <>
                                {project.pendingDrafts.filter((d) => d.state === "pending").map((d) => (
                                    <div className="es-draft" key={d.id}>
                                        <div className="es-meta">{d.author} 待审对照稿 · {d.context} · {new Date(d.createdAt).toLocaleString()}</div>
                                        <div style={{ whiteSpace: "pre-wrap" }}>{d.text}</div>
                                        <div className="es-row" style={{ marginTop: 8 }}>
                                            <button className="es-primary" onClick={() => {
                                                mutate((p) => {
                                                    const dd = p.pendingDrafts.find((x) => x.id === d.id);
                                                    if (dd) dd.state = "approved";
                                                    if (d.targetShotId && d.promptKind) {
                                                        for (const { shot: s } of allShots(p)) if (s.id === d.targetShotId) {
                                                            const list = s.prompts[d.promptKind];
                                                            list.push({ id: uid(), version: (list[list.length - 1]?.version ?? 0) + 1,
                                                                text: d.text, author: d.author, status: "review", createdAt: now() });
                                                        }
                                                    }
                                                }, `批准 ${d.author} 对照稿`);
                                                setNotice("已批准并落为新版本（待审，定版仍由你拍）");
                                            }}><Check size={13} />通过并落正文</button>
                                            <button onClick={() => mutate((p) => {
                                                const dd = p.pendingDrafts.find((x) => x.id === d.id);
                                                if (dd) dd.state = "rejected";
                                            }, `驳回 ${d.author} 对照稿`)}><X size={13} />驳回</button>
                                        </div>
                                    </div>
                                ))}
                                <div className="es-board">
                                    {boardCols.map((col) => (
                                        <div className="es-col" key={col.title}>
                                            <h4>{col.title} <span style={{ color: "var(--es-weak)" }}>{col.items.length}</span></h4>
                                            {col.items.length === 0 && <div className="es-empty">空</div>}
                                            {col.items.map((it) => (
                                                <div className="es-bcard" key={it.key} onClick={it.go}>
                                                    {it.title}<div className="es-meta">{it.meta}</div>
                                                </div>
                                            ))}
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                </section>

                <aside className="es-right">
                    {asset ? (
                        <>
                            <h3>{asset.name} <span className={badgeCls(asset.status)}>{STATUS_LABEL[asset.status]}</span></h3>
                            <p className="es-sub2">{ASSET_KIND_LABEL[asset.kind]}正本 · 被引用 {refCount(project, asset.id)} 镜 · 改动会把已定版引用镜标需复核</p>
                            <div className="es-fields">
                                <label className="es-wide">名称<input value={asset.name}
                                    onChange={(e) => patchAsset({ name: e.target.value })} /></label>
                                <label className="es-wide">摘要<input value={asset.summary}
                                    onChange={(e) => patchAsset({ summary: e.target.value })} /></label>
                                <label className="es-wide">正本详情（小传 / 脸配方 / 妆造卡 / 规则）
                                    <textarea rows={7} value={asset.detail}
                                        onChange={(e) => patchAsset({ detail: e.target.value })} /></label>
                                <label className="es-wide">正本图 storageKey（画布节点，V3 打通后自动带）
                                    <input value={asset.source?.storageKey ?? ""} placeholder="未挂图"
                                        onChange={(e) => patchAsset({ source: e.target.value
                                            ? { projectId: asset.source?.projectId ?? "", nodeId: asset.source?.nodeId ?? "", storageKey: e.target.value }
                                            : undefined })} /></label>
                            </div>
                            <div className="es-actions">
                                <button onClick={() => patchAsset({ status: "review" }, `${asset.name} 送审`)}>送审</button>
                                <button className="es-primary" onClick={() => patchAsset({ status: "locked" }, `${asset.name} 定版`)}>
                                    <Lock size={13} />定版并锁</button>
                                <button onClick={() => patchAsset({ status: "void" }, `${asset.name} 作废`)}>作废</button>
                                <button onClick={() => setAssetId(null)}>回当前镜</button>
                            </div>
                            <p className="es-note">定版只有你能拍。未定版资产被镜引用时镜卡红字警告，且该镜不能定版。</p>
                        </>
                    ) : shot && scene && ep ? (
                        <>
                            <h3>镜 {shot.no} <span className={badgeCls(shot.status)}>{STATUS_LABEL[shot.status]}</span>
                                {shot.needsReview && <span className="es-badge es-warn">需复核</span>}</h3>
                            <p className="es-sub2">{scene.no} {scene.title} · 台词估时 {(shot.dialogue.replace(/[^一-鿿]/g, "").length / 4.5).toFixed(1)} 秒（4.5 字/秒）</p>
                            <div className="es-fields">
                                <label>镜号<input value={shot.no} onChange={(e) => patchShot({ no: e.target.value })} /></label>
                                <label>时长（秒）<input type="number" min={1} value={shot.durationSec}
                                    onChange={(e) => patchShot({ durationSec: Number(e.target.value) || 1 })} /></label>
                                <label>景别<input value={shot.shotSize} onChange={(e) => patchShot({ shotSize: e.target.value })} /></label>
                                <label>运镜<input value={shot.camera} onChange={(e) => patchShot({ camera: e.target.value })} /></label>
                                <label className="es-wide">剧本原文片段<textarea rows={2} value={shot.scriptText}
                                    onChange={(e) => patchShot({ scriptText: e.target.value })} /></label>
                                <label className="es-wide">动作<textarea rows={2} value={shot.action}
                                    onChange={(e) => patchShot({ action: e.target.value })} /></label>
                                <label className="es-wide">台词<input value={shot.dialogue}
                                    onChange={(e) => patchShot({ dialogue: e.target.value })} /></label>
                            </div>

                            <div className="es-rsec">引用资产（改资产自动标需复核）</div>
                            <div className="es-chips" style={{ marginTop: 0 }}>
                                {shot.assetRefs.map((id) => {
                                    const a = assetById(project, id);
                                    return <span key={id} className={`es-chip${!a || a.status !== "locked" ? " es-miss" : ""}`}>
                                        {a ? `${a.name}${a.status !== "locked" ? " 未定版" : ""}` : "引用失效"}
                                        <button style={{ border: "none", padding: "0 0 0 4px" }} aria-label="移除引用"
                                            onClick={() => patchShot({ assetRefs: shot.assetRefs.filter((x) => x !== id) })}>×</button>
                                    </span>;
                                })}
                                {shot.assetRefs.length === 0 && <span className="es-chip">未引用资产</span>}
                            </div>
                            <div className="es-row" style={{ marginTop: 8 }}>
                                <select value="" aria-label="添加资产引用" onChange={(e) => {
                                    if (e.target.value) patchShot({ assetRefs: [...shot.assetRefs, e.target.value] });
                                }}>
                                    <option value="">＋ 引用资产…</option>
                                    {project.assets.filter((a) => !shot.assetRefs.includes(a.id) && a.status !== "void")
                                        .map((a) => <option key={a.id} value={a.id}>{ASSET_KIND_LABEL[a.kind].split(" ")[0]} · {a.name}（{STATUS_LABEL[a.status]}）</option>)}
                                </select>
                            </div>

                            <div className="es-rsec">提示词（版本只增不改，作废保留）</div>
                            <div className="es-ptabs">
                                {PROMPT_KINDS.map(({ kind, label }) => (
                                    <button key={kind} className={`es-ptab${promptKind === kind ? " es-active" : ""}`}
                                        onClick={() => setPromptKind(kind)}>{label}</button>
                                ))}
                            </div>
                            {latestPrompt(shot, promptKind)
                                ? <div className="es-prompt">{latestPrompt(shot, promptKind)!.text}</div>
                                : <div className="es-prompt" style={{ color: "var(--es-weak)" }}>这一类还没写。在下面写第一版，或让 Cooper 转写（先进待审）。</div>}
                            {[...shot.prompts[promptKind]].reverse().map((v) => (
                                <div className="es-ver" key={v.id}>
                                    <span><b>v{v.version}</b> {v.author} · {STATUS_LABEL[v.status]}{v.note ? `（${v.note}）` : ""}</span>
                                    <span className="es-row">
                                        {v.status === "draft" && <button onClick={() => setPromptStatus(v.id, "review")}>送审</button>}
                                        {v.status === "review" && <button onClick={() => setPromptStatus(v.id, "locked")}>定版</button>}
                                        {v.status !== "void" && <button onClick={() => setPromptStatus(v.id, "void")}>作废</button>}
                                    </span>
                                </div>
                            ))}
                            <textarea rows={3} value={promptDraft} placeholder="写新版本提示词…（存为新版本，不覆盖旧版）"
                                onChange={(e) => setPromptDraft(e.target.value)} style={{ marginTop: 8 }} />
                            <div className="es-row" style={{ marginTop: 6 }}>
                                <button onClick={savePromptVersion} disabled={!promptDraft.trim()}>存为新版本</button>
                                <button onClick={() => void copyPromptPack()}><Copy size={13} />复制提示词包</button>
                            </div>

                            <div className="es-rsec">生成候选（V1 手动登记，V3 画布回填）</div>
                            {shot.candidates.map((c) => (
                                <div className="es-ver" key={c.id}>
                                    <span>{c.selected ? "★ " : ""}{c.label}{c.note ? ` · ${c.note}` : ""}</span>
                                    {!c.selected && <button onClick={() => patchShot({
                                        candidates: shot.candidates.map((x) => ({ ...x, selected: x.id === c.id })) })}>设为入选</button>}
                                </div>
                            ))}
                            <div className="es-row" style={{ marginTop: 6 }}>
                                <input value={candLabel} placeholder="候选名，如 首帧候选 2" onChange={(e) => setCandLabel(e.target.value)} />
                                <button disabled={!candLabel.trim()} onClick={() => {
                                    patchShot({ candidates: [...shot.candidates,
                                        { id: uid(), label: candLabel.trim(), selected: shot.candidates.length === 0, createdAt: now() }] });
                                    setCandLabel("");
                                }}>登记候选</button>
                            </div>
                        </>
                    ) : (
                        <div className="es-empty">选一镜看详情。还没有镜就先在分镜页加镜，或载入示例。</div>
                    )}

                    <div className="es-rsec">AI 助手（结果先进待审，不覆盖定版）</div>
                    <div className="es-ai-box">
                        <div className="es-ai-row">
                            <div className="es-who"><div className="es-nm">Cooper</div>
                                <div className="es-d">带技能库与项目口径 · 本机队列 + 私有网</div></div>
                            <span className={badgeCls(chatOnline ? "locked" : "draft")}>{chatOnline ? "已连接" : "离线"}</span>
                        </div>
                        <div className="es-ai-row">
                            <div className="es-who"><div className="es-nm">DeepSeek</div>
                                <div className="es-d">自备 Key · 按岗位选模型（V2）</div></div>
                            <button disabled>未接入</button>
                        </div>
                        <div className="es-ai-row">
                            <div className="es-who"><div className="es-nm">其他 Muse</div>
                                <div className="es-d">通讯录逐个添加 · 对方也要开通通道（V2）</div></div>
                            <button disabled>未接入</button>
                        </div>
                        <div className="es-chat">
                            <div className="es-row" style={{ marginBottom: 8 }}>
                                <span style={{ fontSize: 11, color: "var(--es-weak)" }}>对话对象</span>
                                <button className="es-on">Cooper</button>
                                <button disabled>其他 Muse</button>
                            </div>
                            {chatOnline === false && (
                                <p className="es-offline">队列服务没在跑，对话栏离线。队列随 Everboard 本地服务自动带起，
                                    重启 Everboard 后再回来发话；仍离线就看服务日志里
                                    「EverScript 对话队列」几行。管理功能不受影响。</p>
                            )}
                            <div className="es-chat-log" ref={chatLogRef}>
                                {chat.length === 0 && chatOnline && <div className="es-empty">暂无消息。发一句试试，自动带当前镜上下文。</div>}
                                {chat.slice(-30).map((m, i, arr) => {
                                    const prev = arr[i - 1];
                                    const showCtx = m.role === "user" && m.context &&
                                        !(prev?.role === "user" && prev.context === m.context);
                                    const showName = m.role !== "user" && prev?.role === "user";
                                    return (
                                        <div key={m.id} className={`es-msg-row${m.role === "user" ? " es-me" : ""}`}>
                                            {showCtx && <div className="es-ctx">{m.context}</div>}
                                            {showName && <div className="es-who2">Cooper</div>}
                                            <div className="es-msg">{m.text}</div>
                                        </div>
                                    );
                                })}
                                {awaiting && (
                                    <div className="es-msg-row">
                                        <div className="es-who2">Cooper</div>
                                        <div className="es-msg es-typing">{awaitingLong
                                            ? "回复有点慢，可能 Cooper 那边正忙或通道断了；消息还在队列里，连上会自动回。"
                                            : "Cooper 正在回复…"}</div>
                                    </div>
                                )}
                            </div>
                            <div className="es-chat-in">
                                <input value={chatInput} placeholder={`跟 Cooper 说…（自动带 ${contextLabel}）`}
                                    onChange={(e) => setChatInput(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === "Enter") void sendChat(); }} />
                                <button className="es-primary" onClick={() => void sendChat()} disabled={!chatInput.trim()}>
                                    <Send size={13} />发送</button>
                            </div>
                        </div>
                    </div>

                    {!asset && shot && (
                        <>
                            <div className="es-actions">
                                <button onClick={() => { patchShot({ status: "review" }, `镜 ${shot.no} 送审`); setNotice(`镜 ${shot.no} 已送审`); }}>送审本镜</button>
                                <button className="es-primary" onClick={() => {
                                    const miss = unfinalizedRefs(project, shot);
                                    if (miss.length) { setNotice(`审阅门拦下：${miss.map((a) => a.name).join("、")}未定版，先定版资产再定版本镜`); return; }
                                    patchShot({ status: "locked", needsReview: false }, `镜 ${shot.no} 定版`);
                                    setNotice(`镜 ${shot.no} 已定版并锁`);
                                }}><Lock size={13} />定版并锁</button>
                                <button onClick={() => patchShot({ sentToEdit: !shot.sentToEdit },
                                    `镜 ${shot.no} ${shot.sentToEdit ? "撤回送剪" : "标记送剪"}`)}>
                                    {shot.sentToEdit ? "撤回送剪" : "标记已送剪辑"}</button>
                                <button onClick={() => {
                                    if (!ep || !scene) return;
                                    mutate((p) => {
                                        const sc = p.episodes.find((e) => e.id === ep.id)?.scenes.find((x) => x.id === scene.id);
                                        if (sc) sc.shots = sc.shots.filter((x) => x.id !== shot.id);
                                    }, `删除镜 ${shot.no}`);
                                    setShotId(null);
                                }}><Trash2 size={13} />删除本镜</button>
                            </div>
                            <p className="es-note">定版后下游才能引用；上游改动只标「需复核」，不静默覆盖。任何 AI 都不能定版，定版只有你。</p>
                        </>
                    )}
                </aside>
            </div>
            {notice && <div className="es-notice">{notice}</div>}
        </div>
    );
}

export const scriptDeskPage: PluginPage = {
    id: "everscript:desk",
    title: "剧本台",
    icon: <BookOpenText size={16} />,
    navigation: true,
    Content: ScriptDesk,
};
