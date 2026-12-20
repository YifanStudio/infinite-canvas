// EverScript 剧本台页面：集/场/镜管理、审阅门与定版锁、资产引用、看板、
// 右侧对话栏直连本机队列服务（127.0.0.1:18741，Cooper hook 轮询回复）。
import { useCallback, useEffect, useMemo, useRef, useState} from "react";
import { ArrowDown, ArrowLeft, BookOpenText, Home, Menu, Check, ChevronDown, ChevronRight, Copy, Cpu, Download, Lock, MessageSquare, PanelRightClose, PanelRightOpen, Pencil, Plus, Search, Send, Sparkles, SquarePen, Trash2, Undo2, Upload, X} from "lucide-react";
import type { PluginPage, PluginPageProps} from "@infinite-canvas/plugin-sdk";
import {
ASSET_KIND_LABEL, PROMPT_KINDS, STATUS_LABEL, allShots, assetById, createProject, exportMarkdown,
importMarkdown, latestPrompt, logHistory, newEpisode, newScene, newShot, now, refCount,
sampleProject, uid, unfinalizedRefs, validateProject, buildPromptPack, type PackScope,
type Asset, type AssetKind, type PromptKind, type ScriptProject, type Shot, type Status,
} from "../core/model";
import { COOPER, PERMISSION_LABEL, contactsSignature, loadContacts, type Contact } from "../core/contacts";
import { ACTION_LABEL, ACTIONS_PROTOCOL_HINT, actionSummary, parseActions } from "../core/actions";
import type { PendingAction, PendingDraft } from "../core/model";
import { SKILL_GROUPS, type SkillItem } from "../core/skills";

export const SCRIPT_DOMAIN = "script";
const AUTOSAVE_KEY = "everscript:project";
const LIBRARY_KEY = "everscript:library";
type LibFilter = "all" | "doing" | "pending" | "locked" | "archived";
const STARTERS = [
    { title: "从一个点子写剧本", sub: "一句话想法 → 前提与大纲", prompt: "【起点：从一个点子写剧本】我想从一个点子开始。先问我点子是什么，再按前提·主题·戏核帮我整理成短剧设定，给 2–3 个方向让我拍板，不要直接写全集。" },
    { title: "从上传剧本开始", sub: "导入整集，润色拆镜", prompt: "【起点：从上传剧本开始】我会用顶栏「导入」把剧本导入剧本创作。导入后请先通读，按审稿标准给意见，再提拆场拆镜方案，改稿只作待审建议。" },
    { title: "从爆款拆解开始", sub: "贴链接，拆它怎么做的", prompt: "【起点：从爆款拆解开始】我会贴一个爆款短剧链接/简介。只拆感觉与方法（钩子、反差、节奏、哭点），世界观人物案件造型全部原创，不照搬。" },
    { title: "从资产拆解开始", sub: "提取角色场景道具", prompt: "【起点：从资产拆解开始】请从当前剧本提取全部角色、场景、道具，列成资产清单并标状态；人物资产守设计在前、生成在后，先小传与妆造卡。" },
    { title: "从角色设计开始", sub: "小传 → 妆造卡 → 定版", prompt: "【起点：从角色设计开始】帮我设计一个角色：先人物小传/身份，再妆造卡让我裁定，再道具卡与任务提示词定版，最后才生成。不要跳步抽脸。" },
];
type ModelCap = "text" | "image" | "video" | "audio";
const MODEL_CAPS: { cap: ModelCap; label: string }[] = [
    { cap: "text", label: "剧本" }, { cap: "image", label: "图片" },
    { cap: "video", label: "视频" }, { cap: "audio", label: "音频" },
];
type Tab = "script" | "shots" | "assets" | "board";
type AssetSort = "refs" | "status" | "recent";
const ASSET_SORT_LABEL: Record<AssetSort, string> = { refs: "常用", status: "状态", recent: "最近修改" };
const STATUS_RANK: Record<Status, number> = { review: 0, draft: 1, locked: 2, void: 3 };
interface ChatMsg { id: string; role: string; text: string; context?: string; ts: number; handled?: boolean;
    session?: string; project?: string; reply_to?: string;
    display?: string; attached?: string; attachedLabel?: string}
// 用户气泡只显示原话：技能/引用/多选/审稿全文等附带上下文折叠为小字摘要，
// 发送给对话对象的完整文本不变。老消息无 display 字段时按标记拆分。
const splitUserText = (m: ChatMsg): { main: string; attached: string; label: string } => {
    if (m.display !== undefined) return { main: m.display, attached: m.attached ?? "", label: m.attachedLabel ?? "" };
    let body = m.text; const parts: string[] = []; const labels: string[] = [];
    const skill = body.match(/^【技能：([^】]*)】[^\n]*\n/);
    if (skill) { parts.push(skill[0].trim()); labels.push(`技能 ${skill[1].split("（")[0]}`); body = body.slice(skill[0].length); }
    const marks = ["\n\n【引用】", "\n\n【多选上下文", "\n\n【审稿】", "\n\n【写回协议】"];
    const cut = marks.map((mk) => body.indexOf(mk)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
    const main = (cut === undefined ? body : body.slice(0, cut)).trim();
    const rest = cut === undefined ? "" : body.slice(cut).trim();
    if (rest) {
        parts.push(rest);
        if (rest.includes("【多选上下文")) {
            const heads = [...rest.matchAll(/^\d+\.\s*(.+)$/gm)].map((x) => x[1].replace(/^【|】$/g, "").slice(0, 24));
            if (heads.length) labels.push(heads.join(" · "));
        }
        if (rest.includes("【审稿】")) labels.push("审稿全文");
        const ref = rest.match(/【引用】([^（\n]*)/); if (ref) labels.push(ref[1].trim());
    }
    return { main: main || m.text, attached: parts.join("\n\n"), label: labels.join(" · ") };
};
// 多会话：按「剧本项目 × 对话对象」隔离，插件本地存档；队列消息带 session/project
// 标识（向后兼容的附加字段），回复按 reply_to 落回原会话，不串话。
interface ChatSession { id: string; projectId: string; contactId: string; title: string;
    titleAuto: boolean; legacy?: boolean; createdAt: number; updatedAt: number; messages: ChatMsg[] }
const SESSIONS_KEY = "everscript:chat-sessions";
const EMPTY_CHAT: ChatMsg[] = [];
const sessionTitleFrom = (text: string) => {
    const clean = text.replace(/【[^】]*】/g, "").replace(/\s+/g, " ").trim();
    return clean ? (clean.length > 18 ? `${clean.slice(0, 18)}…` : clean) : "新对话";
};
const relTime = (ts: number) => {
    const diff = Date.now() / 1000 - ts;
    if (diff < 60) return "刚刚";
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    const d = new Date(ts * 1000);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
};

const badgeCls = (s: Status) => `es-badge${s === "review"? " es-review": s === "locked"? " es-locked": s === "void"? " es-warn": ""}`;
function download(name: string, text: string, type = "text/plain;charset=utf-8") {
const url = URL.createObjectURL(new Blob([text], { type}));
const a = document.createElement("a"); a.href = url; a.download = name; a.click();
setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const pushProjectUrl = (id: string | null) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("project", id); else url.searchParams.delete("project");
    window.history.pushState(null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
};
function ScriptDesk({ ctx}: PluginPageProps) {
const [projects, setProjects] = useState<ScriptProject[]>(() => [createProject("未命名项目")]);
const [activeId, setActiveId] = useState<string | null>(null);
const [archived, setArchived] = useState<Record<string, boolean>>({});
const [view, setView] = useState<"overview" | "desk">("overview");
const [menuOpen, setMenuOpen] = useState(false);
const [libFilter, setLibFilter] = useState<LibFilter>("all");
const [newName, setNewName] = useState("");
const [deleteTarget, setDeleteTarget] = useState<null | { id: string; name: string; locked: boolean }>(null);
const [deleteNameInput, setDeleteNameInput] = useState("");
const [deleteLockedOk, setDeleteLockedOk] = useState(false);
const project = projects.find((x) => x.id === activeId) ?? projects[0];
const setProject = useCallback((p: ScriptProject) => {
    setProjects((prev) => prev.some((x) => x.id === p.id) ? prev.map((x) => x.id === p.id ? p : x) : [...prev, p]);
    setActiveId(p.id);
}, []);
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
const [contacts, setContacts] = useState<Contact[]>(loadContacts);
const [chatTargetId, setChatTargetId] = useState<string>(() => {
try { return localStorage.getItem("everscript:chat-target") || "cooper";} catch { return "cooper";}
});
const enabledContacts = contacts.filter((c) => c.enabled);
const chatTarget = enabledContacts.find((c) => c.id === chatTargetId)?? COOPER;
const [sessions, setSessions] = useState<ChatSession[]>([]);
const [activeSession, setActiveSession] = useState<Record<string, string>>({});
const [sessionsLoaded, setSessionsLoaded] = useState(false);
const [sessMenuOpen, setSessMenuOpen] = useState(false);
const [renameId, setRenameId] = useState<string | null>(null);
const [renameText, setRenameText] = useState("");
const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
const [deletedSessions, setDeletedSessions] = useState<string[]>([]);
const deletedSessionsRef = useRef<string[]>([]); deletedSessionsRef.current = deletedSessions;
const [expandedMsgs, setExpandedMsgs] = useState<Record<string, boolean>>({});
interface Mention { type: "review" | "skill" | "asset" | "scene" | "shot"; id: string; label: string }
const [mentions, setMentions] = useState<Mention[]>([]);
const [atOpen, setAtOpen] = useState(false);
const [atQuery, setAtQuery] = useState("");
const [atIndex, setAtIndex] = useState(0);
const [showKeys, setShowKeys] = useState(false);
const [confirmDelete, setConfirmDelete] = useState<null | {
    title: string; body: string; locked: boolean; run: () => void }>(null);
const [confirmLockedOk, setConfirmLockedOk] = useState(false);
// Ctrl/Cmd+点击多选集/场/镜（Shift 连选区间），按点击顺序进对话上下文
interface MultiSel { type: "ep" | "scene" | "shot"; id: string; label: string }
const [multiSel, setMultiSel] = useState<MultiSel[]>([]);
const multiAnchorRef = useRef<Record<string, string>>({});
const multiOrder = (type: MultiSel["type"], id: string) =>
    multiSel.findIndex((m) => m.type === type && m.id === id);
const toggleMulti = (item: MultiSel) => setMultiSel((prev) =>
    prev.some((m) => m.type === item.type && m.id === item.id)
        ? prev.filter((m) => !(m.type === item.type && m.id === item.id))
        : [...prev, item]);
const rangeMulti = (items: MultiSel[], anchorId: string | undefined, targetId: string) => {
    const a = items.findIndex((m) => m.id === anchorId);
    const b = items.findIndex((m) => m.id === targetId);
    if (a < 0 || b < 0) { const hit = items[b]; if (hit) toggleMulti(hit); return; }
    const slice = items.slice(Math.min(a, b), Math.max(a, b) + 1);
    setMultiSel((prev) => [...prev, ...slice.filter((m) =>
        !prev.some((x) => x.type === m.type && x.id === m.id))]);
};
const [online, setOnline] = useState<Record<string, boolean | null>>({});
const scopeKey = `${project.id}|${chatTarget.id}`;
const scopeSessions = sessions
    .filter((s) => s.projectId === project.id && s.contactId === chatTarget.id)
    .sort((a, b) => b.updatedAt - a.updatedAt);
const curSession = scopeSessions.find((s) => s.id === activeSession[scopeKey]) ?? scopeSessions[0] ?? null;
const chat = curSession?.messages ?? EMPTY_CHAT;
const chatOnline = online[chatTarget.id]?? null;
const sessionsRef = useRef(sessions); sessionsRef.current = sessions;
const sessionsLoadedRef = useRef(false);
useEffect(() => {
    if (!sessMenuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSessMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
}, [sessMenuOpen]);
const pickSession = (id: string) => {
    setActiveSession((prev) => ({ ...prev, [scopeKey]: id }));
    setSessMenuOpen(false); setRenameId(null); setConfirmDeleteId(null); setShowStarters(false);
};
const newSession = () => {
    if (curSession && curSession.messages.length === 0) { setSessMenuOpen(false); return; }
    const s: ChatSession = { id: uid(), projectId: project.id, contactId: chatTarget.id,
        title: "新对话", titleAuto: true, createdAt: Date.now() / 1000,
        updatedAt: Date.now() / 1000, messages: [] };
    setSessions((prev) => [...prev, s]);
    setActiveSession((prev) => ({ ...prev, [scopeKey]: s.id }));
    setSessMenuOpen(false); setShowStarters(false);
};
const ensureSession = (contactId = chatTarget.id): ChatSession => {
    const key = `${project.id}|${contactId}`;
    const existing = sessionsRef.current
        .filter((s) => s.projectId === project.id && s.contactId === contactId)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const cur = existing.find((s) => s.id === activeSession[key]) ?? existing[0];
    if (cur) return cur;
    const s: ChatSession = { id: uid(), projectId: project.id, contactId,
        title: "新对话", titleAuto: true, createdAt: Date.now() / 1000,
        updatedAt: Date.now() / 1000, messages: [] };
    setSessions((prev) => [...prev, s]);
    setActiveSession((prev) => ({ ...prev, [key]: s.id }));
    return s;
};
const appendToSession = (sessionId: string, msg: ChatMsg, titleHint?: string) => {
    setSessions((prev) => prev.map((s) => s.id !== sessionId ? s : {
        ...s,
        title: s.titleAuto && s.messages.length === 0 && titleHint ? sessionTitleFrom(titleHint) : s.title,
        updatedAt: Math.max(s.updatedAt, msg.ts),
        messages: s.messages.some((m) => m.id === msg.id) ? s.messages : [...s.messages, msg],
    }));
};
const renameSession = (id: string) => {
    const title = renameText.trim(); if (!title) { setRenameId(null); return; }
    setSessions((prev) => prev.map((s) => s.id === id ? { ...s, title, titleAuto: false } : s));
    setRenameId(null);
};
const deleteSession = (id: string) => {
    // 墓碑：队列里旧消息还在，轮询不得把已删会话复活
    setDeletedSessions((prev) => prev.includes(id) ? prev : [...prev, id]);
    setSessions((prev) => prev.filter((s) => s.id !== id));
    setConfirmDeleteId(null);
    if (curSession?.id === id) {
        const next = scopeSessions.find((s) => s.id !== id);
        setActiveSession((prev) => ({ ...prev, [scopeKey]: next?.id ?? "" }));
    }
};
const [chatInput, setChatInput] = useState("");
const [toolPanel, setToolPanel] = useState<null | "skills" | "models">(null);
const [showStarters, setShowStarters] = useState(false);
useEffect(() => { setShowStarters(false); }, [curSession?.id, chatTarget.id, project.id]);
useEffect(() => { if (chat.length > 0) setShowStarters(false); }, [chat.length]);
const [skillCat, setSkillCat] = useState("全部");
const [skillQuery, setSkillQuery] = useState("");
const [selSkill, setSelSkill] = useState<(SkillItem & { cat: string }) | null>(null);
const [modelCap, setModelCap] = useState<ModelCap>("text");
const [modelList, setModelList] = useState<{ value: string; label: string }[] | null>(null);
const [modelErr, setModelErr] = useState("");
const [modelSel, setModelSel] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem("everscript:model-sel") || "{}"); } catch { return {}; }
});
const [modelRatio, setModelRatio] = useState("9:16");
const [modelDur, setModelDur] = useState("5");
const [generating, setGenerating] = useState(false);
const selectContact = (id: string) => {
setChatTargetId(id);
try { localStorage.setItem("everscript:chat-target", id);} catch { /* 本机配置不可写只影响下次打开 */ }
};
// 通讯录配置在设置层改，轮询签名同步进对话区，不需刷新。
useEffect(() => {
let sig = contactsSignature();
const t = setInterval(() => {
const next = contactsSignature();
if (next !== sig) { sig = next; setContacts(loadContacts());}
}, 2500);
return () => clearInterval(t);
}, []);
const rightRef = useRef<HTMLElement>(null);
const [closedSec, setClosedSec] = useState<Record<string, boolean>>(() => {
try { return JSON.parse(localStorage.getItem("everscript:closed-sec") || "{}");} catch { return {};}
});
const toggleSec = (key: string) => setClosedSec((prev) => {
const next = {...prev, [key]: !prev[key]};
try { localStorage.setItem("everscript:closed-sec", JSON.stringify(next));} catch { /* 偏好不可写只影响下次 */ }
return next;
});
const secHead = (key: string, title: string) => (
<button className="es-rsec es-sec-head" aria-expanded={!closedSec[key]} onClick={() => toggleSec(key)}>
<ChevronRight size={12} className={`es-chev${closedSec[key] ? "" : " es-open"}`} />{title}
</button>);
const [rightCollapsed, setRightCollapsed] = useState(() => {
try { return localStorage.getItem("everscript:right-collapsed") === "1";} catch { return false;}
});
const toggleRight = () => setRightCollapsed((v) => {
try { localStorage.setItem("everscript:right-collapsed", v ? "0" : "1");} catch { /* 同上 */ }
return !v;
});
const [rightTab, setRightTab] = useState<"detail" | "chat">(() => {
try { return localStorage.getItem("everscript:right-tab") === "chat"? "chat": "detail";} catch { return "detail";}
});
const [seenChat, setSeenChat] = useState<Record<string, number>>(() => {
try { return JSON.parse(localStorage.getItem("everscript:seen-chat") || "{}"); } catch { return {}; }
});
const markSeen = (id: string, len: number) => setSeenChat((prev) => {
    if (prev[id] === len) return prev;
    const next = { ...prev, [id]: len };
    try { localStorage.setItem("everscript:seen-chat", JSON.stringify(next)); } catch { /* 偏好 */ }
    return next;
});
const switchRightTab = (t: "detail" | "chat") => {
setRightTab(t);
try { localStorage.setItem("everscript:right-tab", t);} catch { /* 偏好不可写只影响下次 */ }
};
const seenBaselineRef = useRef(false);
useEffect(() => {
    if (!sessionsLoaded || seenBaselineRef.current) return;
    seenBaselineRef.current = true;
    setSeenChat((prev) => {
        const next = { ...prev }; let changed = false;
        for (const sess of sessions) if (next[sess.id] === undefined) {
            next[sess.id] = sess.messages.length; changed = true;
        }
        if (changed) try { localStorage.setItem("everscript:seen-chat", JSON.stringify(next)); } catch { /* 偏好 */ }
        return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
}, [sessionsLoaded]);
useEffect(() => {
if (rightTab === "chat" && !rightCollapsed && curSession) markSeen(curSession.id, chat.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
}, [chat, rightTab, rightCollapsed, curSession]);
const sessionUnread = (s: ChatSession) => s.messages.length > (seenChat[s.id]?? 0)
    && s.messages[s.messages.length - 1]?.role !== "user"
    && !(rightTab === "chat" && !rightCollapsed && curSession?.id === s.id);
const contactUnread = (c: Contact) => sessions.some((s) => s.projectId === project.id && s.contactId === c.id && sessionUnread(s));
const chatUnread = contacts.some(contactUnread);
// 右栏可拖上限 min(760px, 窗口 50%)，同时保中栏最小可用宽 520px（左栏 252px）。
const rightMaxWidth = () => Math.max(320,
    Math.min(760, window.innerWidth * 0.5, window.innerWidth - 252 - 520));
const [rightWidth, setRightWidth] = useState(() => {
try { const v = Number(localStorage.getItem("everscript:right-width")); return v >= 320 && v <= 760? v: 384;}
catch { return 384;}
});
useEffect(() => {
    const clamp = () => setRightWidth((w) => Math.min(w, rightMaxWidth()));
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
}, []);
const dragRightEdge = (e: React.PointerEvent) => {
e.preventDefault();
const box = rightRef.current?.getBoundingClientRect(); if (!box) return;
const maxW = rightMaxWidth();
const move = (ev: PointerEvent) => {
const w = Math.round(Math.min(maxW, Math.max(320, box.right - ev.clientX)));
setRightWidth(w);
try { localStorage.setItem("everscript:right-width", String(w));} catch { /* 偏好不可写只影响下次 */ }
};
const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);};
window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
};
const [candLabel, setCandLabel] = useState("");
const [packScope, setPackScope] = useState<PackScope>("shot");
const [packModal, setPackModal] = useState<PackScope | null>(null);
const [packFormat, setPackFormat] = useState<"md" | "json">("md");
const [packLock, setPackLock] = useState(true);
const [packAssets, setPackAssets] = useState(true);
const [candPlatform, setCandPlatform] = useState("即梦");
const [candLink, setCandLink] = useState("");
const [candNote, setCandNote] = useState("");
const [candSelectNow, setCandSelectNow] = useState(false);
const [moreMenu, setMoreMenu] = useState(false);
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
const lib = await ctx.storage.get<{ projects: unknown[]; archived?: Record<string, boolean> }>(LIBRARY_KEY).catch(() => null);
const sessStore = await ctx.storage.get<{ sessions: ChatSession[]; active: Record<string, string>; deleted?: string[] }>(SESSIONS_KEY).catch(() => null);
if (cancelled) return;
if (Array.isArray(sessStore?.sessions)) {
    setSessions(sessStore.sessions.filter((s) => s && s.id && Array.isArray(s.messages)));
    setActiveSession(sessStore.active ?? {});
    if (Array.isArray(sessStore.deleted)) setDeletedSessions(sessStore.deleted);
}
sessionsLoadedRef.current = true; setSessionsLoaded(true);
const libProjects = (lib?.projects ?? []).map((x) => validateProject(x)).filter((x): x is ScriptProject => !!x);
// 老单项目数据迁移为第一部剧，不丢数据；库里已有则以库为准。
const list = libProjects.length ? libProjects : [initial ?? createProject("未命名项目")];
if (initial && libProjects.length && !libProjects.some((x) => x.id === initial!.id)
    && initial.episodes.some((e) => e.scenes.some((sc) => sc.shots.length))) list.unshift(initial);
setProjects(list); setArchived(lib?.archived ?? {});
const wanted = new URLSearchParams(window.location.search).get("project");
const p = list.find((x) => x.id === wanted) ?? list[0];
setActiveId(p.id); setLoaded(true);
if (wanted && p.id === wanted) setView("desk");
const ep = p.episodes[0]; const scene = ep?.scenes.find((s) => s.shots.length)?? ep?.scenes[0];
setEpId(ep?.id?? null); setExpandedEpId(ep?.id?? null); setSceneId(scene?.id?? null); setShotId(scene?.shots[0]?.id?? null);
})();
return () => { cancelled = true;};
// 只挂载时跑一次
// eslint-disable-next-line react-hooks/exhaustive-deps
}, []);

const projectsRef = useRef(projects); projectsRef.current = projects;
const archivedRef = useRef(archived); archivedRef.current = archived;
const persist = useCallback(async (p: ScriptProject) => {
await ctx.storage.set(LIBRARY_KEY, { projects: projectsRef.current, archived: archivedRef.current }).catch(() => {});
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
}, [projects, archived, project, loaded, persist]);
useEffect(() => {
if (!sessionsLoaded) return;
const t = setTimeout(() => {
    void ctx.storage.set(SESSIONS_KEY, { sessions, active: activeSession, deleted: deletedSessions }).catch(() => {});
}, 500);
return () => clearTimeout(t);
}, [sessions, activeSession, deletedSessions, sessionsLoaded, ctx]);
// 结构化写回：助手回复带 everscript-actions 标记块 → 解析落待审卡（按消息去重，
// 驳回后不重建）；只读权限联系人回复只展示不落卡。任何 AI 不能定版。
useEffect(() => {
    if (!loaded || !sessionsLoaded) return;
    const additions = new Map<string, { author: string; context: string;
        action: PendingAction; sourceMsgId: string }[]>();
    for (const s of sessions) {
        const contact = contacts.find((c) => c.id === s.contactId);
        if (contact?.permission === "read") continue;
        const proj = projectsRef.current.find((p) => p.id === s.projectId);
        if (!proj) continue;
        for (const m of s.messages) {
            if (m.role === "user" || !m.text.includes("everscript-actions")) continue;
            if (proj.pendingDrafts.some((d) => d.sourceMsgId === m.id)) continue;
            const { actions } = parseActions(m.text);
            if (!actions.length) continue;
            const list = additions.get(s.projectId) ?? [];
            for (const action of actions)
                list.push({ author: contact?.name ?? "文本模型", context: m.context ?? s.title,
                    action, sourceMsgId: m.id });
            additions.set(s.projectId, list);
        }
    }
    if (!additions.size) return;
    setProjects((prev) => prev.map((p) => {
        const list = additions.get(p.id); if (!list) return p;
        const next: ScriptProject = JSON.parse(JSON.stringify(p));
        for (const item of list) {
            if (next.pendingDrafts.some((d) => d.sourceMsgId === item.sourceMsgId
                && JSON.stringify(d.action) === JSON.stringify(item.action))) continue;
            next.pendingDrafts.push({ id: uid(), author: item.author, createdAt: now(),
                context: item.context, text: actionSummary(item.action), state: "pending",
                action: item.action, sourceMsgId: item.sourceMsgId,
                targetEpId: ep?.id, targetSceneId: scene?.id });
            logHistory(next, `${item.author} ${ACTION_LABEL[item.action.type]}进待审`);
        }
        next.updatedAt = now();
        return next;
    }));
    setNotice("AI 产出已进制片看板「待我审」，点卡批准或驳回");
    // ep/scene 只作落点兜底，不进依赖避免重复触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
}, [sessions, loaded, sessionsLoaded, contacts]);
// 地址即状态：?project=<id> 直达/刷新恢复对应剧；无参数（左栏点剧本创作）回总览。
useEffect(() => {
    if (!loaded) return;
    const sync = () => {
        const wanted = new URLSearchParams(window.location.search).get("project");
        if (wanted && projectsRef.current.some((x) => x.id === wanted)) {
            setActiveId(wanted); setView("desk");
        } else if (!wanted) setView("overview");
    };
    window.addEventListener("popstate", sync);
    const t = setInterval(sync, 800);
    return () => { window.removeEventListener("popstate", sync); clearInterval(t); };
}, [loaded]);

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
? `第 ${ep.no} 集 ${scene.no} ${scene.title}${shot? ` 镜 ${shot.no}`: ""}`: "未选集/场";

const selectEpScene = (eId: string, sId?: string) => {
const e = project.episodes.find((x) => x.id === eId);
const s = e?.scenes.find((x) => x.id === sId)?? e?.scenes[0];
setEpId(eId); setExpandedEpId(eId); setSceneId(s?.id?? null); setShotId(s?.shots[0]?.id?? null);
// 选场联动右栏详情（上下文胶囊随 scene/shot 派生同步）
switchRightTab("detail"); if (rightCollapsed) toggleRight();
};
// 点镜卡联动：选中该镜 + 右栏详情切到该镜 + 胶囊同步
const selectShot = (id: string) => {
setMultiSel([]);
setShotId(id); switchRightTab("detail"); if (rightCollapsed) toggleRight();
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

// ---- 对话栏：多会话按「项目 × 联系人」隔离，轮询 /thread 探测连接并把新消息
// 归档进对应会话（消息带 session 标识；回复按 reply_to 回原会话；无标识的老历史
// 迁移为该联系人在当前项目下的第一个会话）。上下文最小化：只带当前集/场/镜标签
// 与 Liu 主动发送/送审的文本，不发全工程。
const contactsRef = useRef(contacts); contactsRef.current = contacts;
const loadedRef = useRef(false); loadedRef.current = loaded;
const viewRef = useRef(view); viewRef.current = view;
const ingestQueue = useCallback((contact: Contact, msgs: ChatMsg[]) => {
    if (!sessionsLoadedRef.current || !loadedRef.current) return;
    setSessions((prev) => {
        const known = new Map<string, string>();
        for (const s of prev) for (const m of s.messages) known.set(m.id, s.id);
        const fresh = msgs.filter((m) => !known.has(m.id) && !(m.session && deletedSessionsRef.current.includes(m.session))).sort((a, b) => a.ts - b.ts);
        if (!fresh.length) return prev;
        let next = prev.map((s) => ({ ...s, messages: [...s.messages] }));
        const byId = new Map(next.map((s) => [s.id, s]));
        const legacySession = () => {
            let s = next.find((x) => x.legacy && x.contactId === contact.id
                && x.projectId === projectRef.current.id);
            if (!s) {
                s = { id: uid(), projectId: projectRef.current.id, contactId: contact.id,
                    title: "新对话", titleAuto: true, legacy: true,
                    createdAt: fresh[0].ts, updatedAt: fresh[0].ts, messages: [] };
                next = [...next, s]; byId.set(s.id, s);
            }
            return s;
        };
        for (const m of fresh) {
            let target = (m.session && byId.get(m.session))
                || (m.reply_to && byId.get(known.get(m.reply_to) ?? ""))
                || null;
            if (!target && m.session && m.project) {
                // 本地存档丢了但消息带标识：按标识重建会话，不串进别的剧。
                target = { id: m.session, projectId: m.project, contactId: contact.id,
                    title: "新对话", titleAuto: true, createdAt: m.ts, updatedAt: m.ts, messages: [] };
                next = [...next, target]; byId.set(target.id, target);
            }
            if (!target) {
                // 无标识老历史只在进单剧工作台后迁移，落当前剧，不落占位/总览项目。
                if (viewRef.current !== "desk") continue;
                target = legacySession();
            }
            if (target.titleAuto && target.messages.length === 0 && m.role === "user")
                target.title = sessionTitleFrom(m.text);
            target.messages.push(m);
            target.updatedAt = Math.max(target.updatedAt, m.ts);
            known.set(m.id, target.id);
        }
        return next;
    });
}, []);
const refreshChat = useCallback(async () => {
await Promise.all(contactsRef.current.map(async (c) => {
try {
const r = await fetch(`http://${c.host}/thread`, { signal: AbortSignal.timeout(3000)});
if (!r.ok) throw new Error(String(r.status));
const msgs = await r.json() as ChatMsg[];
ingestQueue(c, msgs);
setOnline((prev) => ({...prev, [c.id]: true}));
} catch { setOnline((prev) => ({...prev, [c.id]: false}));}
}));
}, [ingestQueue]);
// 自动滚动策略：仅当用户已在底部附近、自己刚发消息或刚切会话时才滚到底；
// 上翻看历史时新回复只亮「回到底部」按钮，轮询刷新不重置滚动位置。
const nearBottomRef = useRef(true);
const scrollPosRef = useRef<Record<string, number>>({});
const curSessionIdRef = useRef(""); curSessionIdRef.current = curSession?.id ?? "";
const forceScrollRef = useRef(true);
const prevChatRef = useRef<{ session: string; len: number }>({ session: "", len: 0 });
const [hasNewBelow, setHasNewBelow] = useState(false);
const scrollChatBottom = () => {
    const el = chatLogRef.current; if (!el) return;
    el.scrollTop = el.scrollHeight; nearBottomRef.current = true; setHasNewBelow(false);
};
const onChatScroll = () => {
    const el = chatLogRef.current; if (!el) return;
    if (curSessionIdRef.current) scrollPosRef.current[curSessionIdRef.current] = el.scrollTop;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    nearBottomRef.current = near;
    if (near) {
        setHasNewBelow(false);
        const sess = sessionsRef.current.find((x) => x.id === curSessionIdRef.current);
        if (sess) markSeen(sess.id, sess.messages.length);
    }
};
const restoreChatScroll = (sessionId: string) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
        const el = chatLogRef.current; if (!el) return;
        const saved = scrollPosRef.current[sessionId];
        if (saved !== undefined) {
            el.scrollTop = Math.min(saved, Math.max(0, el.scrollHeight - el.clientHeight));
            nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            setHasNewBelow(!nearBottomRef.current);
        } else scrollChatBottom();
    }));
};
useEffect(() => {
    const prev = prevChatRef.current;
    const sessionChanged = prev.session !== (curSession?.id ?? "");
    const grew = chat.length > prev.len;
    prevChatRef.current = { session: curSession?.id ?? "", len: chat.length };
    if (sessionChanged) {
        forceScrollRef.current = false;
        restoreChatScroll(curSession?.id ?? "");
    } else if (forceScrollRef.current || nearBottomRef.current) {
        forceScrollRef.current = false; scrollChatBottom();
    } else if (grew) setHasNewBelow(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
}, [chat, chatTarget.id, curSession?.id]);
useEffect(() => {
    if (rightTab !== "chat" || rightCollapsed) return;
    const sess = curSession;
    const hadUnread = !!sess && sess.messages.length > (seenChat[sess.id] ?? 0)
        && sess.messages[sess.messages.length - 1]?.role !== "user";
    if (hadUnread) requestAnimationFrame(() => requestAnimationFrame(scrollChatBottom));
    else restoreChatScroll(sess?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
}, [rightTab, rightCollapsed]);
useEffect(() => {
void refreshChat();
const t = setInterval(() => void refreshChat(), 2500);
return () => clearInterval(t);
}, [refreshChat, contacts, sessionsLoaded, loaded]);
const postQueue = async (contact: Contact, text: string, context: string,
    session: string, projectId: string): Promise<ChatMsg> => {
const r = await fetch(`http://${contact.host}/send`, { method: "POST", headers: { "Content-Type": "application/json"},
body: JSON.stringify({ text, context, session, project: projectId}), signal: AbortSignal.timeout(5000)});
if (!r.ok) throw new Error(String(r.status));
return await r.json() as ChatMsg;
};
const sendChat = async (override?: string) => {
const raw = (override ?? chatInput).trim(); if (!raw && !mentions.length) return;
setShowStarters(false);
const reviewMention = mentions.find((m) => m.type === "review");
const reviewIntent = !!ep && (!!reviewMention || /(审一下|审稿|送审|帮我审|看看这集|审这集)/.test(raw));
const target = reviewMention && reviewMention.id !== "model"
    ? enabledContacts.find((c) => c.id === reviewMention.id) ?? chatTarget : chatTarget;
if (reviewMention?.id === "model") { await generateWithModel(reviewIntent); return; }
const refMentions = mentions.filter((m) => m.type === "asset" || m.type === "scene" || m.type === "shot");
const refText = refMentions.length
    ? `\n\n【引用】${refMentions.map((m) => m.label).join("、")}（请结合这些资产/场/镜处理）` : "";
const multiText = multiSel.length ? "\n\n【多选上下文（按顺序）】\n" + multiSel.map((m, i) => {
    if (m.type === "ep") {
        const e = project.episodes.find((x) => x.id === m.id);
        return e ? `${i + 1}. 第 ${e.no} 集《${e.title}》\n` + e.scenes.map((sc) =>
            `【${sc.no} ${sc.title}】${sc.script.trim() || "（本场剧本未写）"}`).join("\n") : "";
    }
    if (m.type === "scene") {
        for (const e of project.episodes) {
            const sc = e.scenes.find((x) => x.id === m.id);
            if (sc) return `${i + 1}. 【${sc.no} ${sc.title}】\n${sc.script.trim() || "（本场剧本未写）"}\n`
                + sc.shots.map((sh) => `镜 ${sh.no}（${sh.shotSize} · ${sh.camera} · ${sh.durationSec} 秒）动作：${sh.action}${sh.dialogue ? ` 台词：${sh.dialogue}` : ""}`).join("\n");
        }
        return "";
    }
    const hit = shotsAll.find(({ shot: s }) => s.id === m.id);
    return hit ? `${i + 1}. 镜 ${hit.shot.no}（${hit.shot.shotSize} · ${hit.shot.camera} · ${hit.shot.durationSec} 秒）动作：${hit.shot.action}${hit.shot.dialogue ? ` 台词：${hit.shot.dialogue}` : ""}` : "";
}).filter(Boolean).join("\n\n") : "";
const reviewBody = reviewIntent && ep ? "\n\n【审稿】请审第 " + ep.no + " 集《" + ep.title + "》，当前停在 " + contextLabel + "。"
    + "按审稿标准给意见：每个人物在场理由、每个反应支点、机制一遍看懂、每场必要性、台词像人说话；"
    + "指出问题并给改法，改稿只作待审建议，不要替我定版。\n\n"
    + ep.scenes.map((sc) => ["【" + sc.no + " " + sc.title + "】", sc.script.trim() || "（本场剧本未写）",
        ...sc.shots.map((sh) => "镜 " + sh.no + "（" + sh.shotSize + " · " + sh.camera + " · " + sh.durationSec + " 秒 · " + STATUS_LABEL[sh.status] + "）动作：" + (sh.action || "未填") + (sh.dialogue ? " 台词：" + sh.dialogue : ""))].join("\n")).join("\n\n") : "";
const wantsAction = /(拆镜|拆分镜|改剧本|改稿|建资产|新资产|写提示词|提示词)/.test(raw);
const text = (selSkill
    ? `【技能：${selSkill.name}（${selSkill.cat}）】${selSkill.desc}。请按这个岗位/技能处理下面这件事${selSkill.cat === "导演" ? "（导演点名制：只用这一套）" : ""}，产物只作待审建议。\n${raw}`
    : raw) + refText + multiText + reviewBody + (wantsAction ? `\n\n${ACTIONS_PROTOCOL_HINT}` : "");
const session = ensureSession(target.id);
if (target.id !== chatTarget.id) selectContact(target.id);
forceScrollRef.current = true;
try {
const row = await postQueue(target, text, contextLabel, session.id, project.id);
const attachedParts = [selSkill ? `【技能：${selSkill.name}（${selSkill.cat}）】${selSkill.desc}` : "",
    refText.trim(), multiText.trim(), reviewBody.trim(),
    wantsAction ? ACTIONS_PROTOCOL_HINT : ""].filter(Boolean);
const attachedLabel = [multiSel.length ? multiSel.map((m) => m.label).join(" · ") : "",
    reviewIntent && ep ? `第 ${ep.no} 集审稿全文` : "",
    refMentions.length ? refMentions.map((m) => m.label).join("、") : "",
    selSkill ? `技能 ${selSkill.name}` : ""].filter(Boolean).join(" · ");
appendToSession(session.id, { ...row, session: session.id, project: project.id,
    display: raw || mentions.map((m) => m.label).join(" "),
    attached: attachedParts.join("\n\n"), attachedLabel }, raw);
if (reviewIntent && ep) mutate((p) => { const e = p.episodes.find((x) => x.id === ep.id); if (e && e.status !== "locked") e.status = "review"; },
    `第 ${ep.no} 集对话送 ${target.name} 审`);
if (!override) { setChatInput(""); setMentions([]); }
setOnline((prev) => ({...prev, [target.id]: true})); void refreshChat();
setNotice(`已发送给 ${target.name}，回复会落进对话栏（约十几秒）`);
} catch {
setOnline((prev) => ({...prev, [target.id]: false}));
setNotice(`${target.name} 的队列离线，消息没发出去`);
}
};
const openModels = async (cap: ModelCap) => {
    setModelCap(cap); setToolPanel("models"); setModelList(null); setModelErr("");
    try {
        const list = await ctx.models.listModels({ capability: cap });
        setModelList([...list]);
        if (!modelSel[cap]) {
            try { const d = await ctx.models.defaultModel({ capability: cap });
                if (d) setModelSel((prev) => ({ ...prev, [cap]: d })); } catch { /* 无默认模型 */ }
        }
    } catch { setModelList([]); setModelErr("宿主渠道还没配置好这类模型，去设置 → 渠道填 Key 并拉取模型列表。"); }
};
const pickModel = (value: string) => {
    const next = { ...modelSel, [modelCap]: value }; setModelSel(next);
    try { localStorage.setItem("everscript:model-sel", JSON.stringify(next)); } catch { /* 偏好 */ }
};
const generateWithModel = async (forReview = false) => {
    const prompt = chatInput.trim();
    if (!prompt || generating) return;
    const model = modelSel.text;
    const label = modelList?.find((m) => m.value === model)?.label ?? model ?? "宿主文本模型";
    setGenerating(true);
    try {
        const { text } = await ctx.models.generateText({
            prompt: `当前上下文：${contextLabel}。项目《${project.name}》。\n${selSkill ? `按技能「${selSkill.name}（${selSkill.cat}）」处理。\n` : ""}${prompt}${forReview && ep ? `\n\n【审稿】请审第 ${ep.no} 集《${ep.title}》：每个人物在场理由、每个反应支点、机制一遍看懂、每场必要性、台词像人说话；指出问题并给改法，改稿只作待审建议。\n\n` + ep.scenes.map((sc) => `【${sc.no} ${sc.title}】\n${sc.script.trim() || "（本场剧本未写）"}`).join("\n\n") : ""}\n产物只作待审建议，不要声称已定版。\n\n${ACTIONS_PROTOCOL_HINT}`,
            model: model || undefined,
        });
        const session = ensureSession();
        appendToSession(session.id, { id: uid(), role: "user", text: prompt,
            context: contextLabel, ts: Date.now() / 1000 }, prompt);
        appendToSession(session.id, { id: uid(), role: "assistant", text,
            context: `文本模型 ${label}`, ts: Date.now() / 1000 + 0.001 });
        if (!parseActions(text).actions.length)
            mutate((p) => { p.pendingDrafts.push({ id: uid(), author: label, createdAt: now(),
                context: contextLabel, text, state: "pending" }); }, `${label} 出稿进制片看板待我审`);
        if (forReview && ep) mutate((p) => { const e = p.episodes.find((x) => x.id === ep.id);
            if (e && e.status !== "locked") e.status = "review"; }, `第 ${ep.no} 集对话送文本模型审`);
        setChatInput(""); setMentions([]); setToolPanel(null);
        setNotice(`已用 ${label} 出稿，已进制片看板「待我审」（署名模型名），点卡批准或驳回；定版仍由你拍`);
    } catch {
        setNotice("文本模型调用失败：多半是渠道未配置或 Key 无效，去设置 → 渠道检查。没有伪造结果。");
    } finally { setGenerating(false); }
};
// 送审改走对话：消息含审稿意图时自动附当前集全文并置待审（见 sendChat），顶栏无送审按钮。
// 权限落地：AI 产出带结构化标记自动进制片看板「待我审」，对话里只留一句提示，无转待审按钮；只读只展示。任何 AI 不能定版。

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
setPromptDraft(""); setNotice(`已存为 v${v.version}（草稿，标待我批准后拍板）`);
};
const setPromptStatus = (versionId: string, status: Status) => {
if (!shot) return;
const list = shot.prompts[promptKind].map((v) => v.id === versionId? {...v, status}: v);
patchShot({ prompts: {...shot.prompts, [promptKind]: list}},
`镜 ${shot.no} 提示词${STATUS_LABEL[status]}`);
};
const exportPack = async (mode: "copy" | "md" | "json", scope: PackScope = packScope) => {
if (!shot || !scene || !ep) return;
const pack = buildPromptPack(project, ep, scene, shot, scope, { includeLock: packLock, includeAssets: packAssets });
if (mode === "copy") {
try { await navigator.clipboard.writeText(pack.md); setNotice(`提示词包已复制（${pack.shotCount} 镜），去外部平台生成后回本镜登记候选`); }
catch { setNotice("复制失败，浏览器没给剪贴板权限，可改下载 MD"); }
} else if (mode === "md") { download(`${pack.title}.md`, pack.md, "text/markdown;charset=utf-8"); setNotice(`已下载 ${pack.title}.md（${pack.shotCount} 镜）`); }
else { download(`${pack.title}.json`, pack.json, "application/json;charset=utf-8"); setNotice(`已下载 ${pack.title}.json（${pack.shotCount} 镜）`); }
};

const copyShotPrompt = async (s: Shot, kind: PromptKind) => {
const v = latestPrompt(s, kind);
const label = PROMPT_KINDS.find((k) => k.kind === kind)?.label ?? kind;
if (!v) { setNotice(`镜 ${s.no} ${label}提示词还没写`); return; }
const refs = s.assetRefs.map((id) => assetById(project, id)).filter(Boolean) as Asset[];
const text = refs.length ? `${v.text}\n引用资产：${refs.map((a) => `${a.name}（${STATUS_LABEL[a.status]}）`).join("、")}` : v.text;
try { await navigator.clipboard.writeText(text);
setNotice(`已复制${label}提示词，去即梦/可灵粘贴；引用资产记得上传正本图`); }
catch { setNotice("复制失败，浏览器没给剪贴板权限"); }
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
// ---- 删除：集/场/镜/资产/提示词版本，确认弹窗写明连带影响，已定版额外确认 ----
const askDelete = (title: string, body: string, locked: boolean, run: () => void) => {
    setConfirmLockedOk(false);
    setConfirmDelete({ title, body, locked, run });
};
const fixSelectionAfterDelete = (p: ScriptProject) => {
    const e = p.episodes.find((x) => x.id === epId) ?? p.episodes[0];
    const sc = e?.scenes.find((x) => x.id === sceneId) ?? e?.scenes[0];
    setEpId(e?.id ?? null); setExpandedEpId(e?.id ?? null);
    setSceneId(sc?.id ?? null);
    setShotId(sc?.shots.find((x) => x.id === shotId)?.id ?? sc?.shots[0]?.id ?? null);
    if (assetId && !p.assets.some((a) => a.id === assetId)) setAssetId(p.assets[0]?.id ?? null);
};
const deleteEpisode = (id: string) => {
    const e = project.episodes.find((x) => x.id === id); if (!e) return;
    const shotCount = e.scenes.reduce((n, s) => n + s.shots.length, 0);
    const locked = e.status === "locked" || e.scenes.some((s) =>
        s.status === "locked" || s.shots.some((sh) => sh.status === "locked"));
    askDelete(`删除第 ${e.no} 集《${e.title}》`,
        `连带删除 ${e.scenes.length} 场、${shotCount} 镜及其提示词版本，删后不能恢复。`, locked, () => {
            const next = mutate((p) => { p.episodes = p.episodes.filter((x) => x.id !== id); },
                `删除第 ${e.no} 集`);
            setMultiSel((prev) => prev.filter((m) => m.id !== id));
            fixSelectionAfterDelete(next); setNotice(`已删除第 ${e.no} 集`);
        });
};
const deleteScene = (epIdOf: string, id: string) => {
    const e = project.episodes.find((x) => x.id === epIdOf);
    const sc = e?.scenes.find((x) => x.id === id); if (!e || !sc) return;
    const locked = sc.status === "locked" || sc.shots.some((sh) => sh.status === "locked");
    askDelete(`删除场 ${sc.no} ${sc.title}`,
        `连带删除本场 ${sc.shots.length} 镜及其提示词版本，删后不能恢复。`, locked, () => {
            const next = mutate((p) => {
                const ee = p.episodes.find((x) => x.id === epIdOf);
                if (ee) ee.scenes = ee.scenes.filter((x) => x.id !== id);
            }, `删除场 ${sc.no}`);
            setMultiSel((prev) => prev.filter((m) => m.id !== id));
            fixSelectionAfterDelete(next); setNotice(`已删除场 ${sc.no}`);
        });
};
const deleteShot = (id: string) => {
    const hit = shotsAll.find(({ shot: s }) => s.id === id); if (!hit) return;
    askDelete(`删除镜 ${hit.shot.no}`,
        `连带删除该镜全部提示词版本与生成候选，删后不能恢复。`,
        hit.shot.status === "locked", () => {
            const next = mutate((p) => {
                for (const e of p.episodes) for (const sc of e.scenes)
                    sc.shots = sc.shots.filter((x) => x.id !== id);
            }, `删除镜 ${hit.shot.no}`);
            setMultiSel((prev) => prev.filter((m) => m.id !== id));
            fixSelectionAfterDelete(next); setNotice(`已删除镜 ${hit.shot.no}`);
        });
};
const deleteAsset = (id: string) => {
    const a = project.assets.find((x) => x.id === id); if (!a) return;
    const refs = shotsAll.filter(({ shot: s }) => s.assetRefs.includes(id));
    askDelete(`删除资产「${a.name}」`,
        refs.length ? `被 ${refs.length} 镜引用（${refs.map(({ shot: s }) => `镜${s.no}`).join("、")}），删除后这些镜的引用一并移除。`
            : "没有镜引用它，删后不能恢复。",
        a.status === "locked", () => {
            const next = mutate((p) => {
                p.assets = p.assets.filter((x) => x.id !== id);
                for (const { shot: s } of allShots(p))
                    s.assetRefs = s.assetRefs.filter((x) => x !== id);
            }, `删除资产 ${a.name}`);
            fixSelectionAfterDelete(next); setNotice(`已删除资产「${a.name}」`);
        });
};
const deletePromptVersion = (versionId: string) => {
    if (!shot) return;
    const v = shot.prompts[promptKind].find((x) => x.id === versionId); if (!v) return;
    askDelete(`删除提示词 v${v.version}`,
        `镜 ${shot.no} · ${PROMPT_KINDS.find((k) => k.kind === promptKind)?.label}，删后不能恢复（作废是保留记录，删除是彻底移除）。`,
        v.status === "locked", () => {
            patchShot({ prompts: { ...shot.prompts,
                [promptKind]: shot.prompts[promptKind].filter((x) => x.id !== versionId) } },
                `镜 ${shot.no} 删除提示词 v${v.version}`);
            setNotice(`已删除提示词 v${v.version}`);
        });
};
const deleteMulti = () => {
    if (!multiSel.length) return;
    const locked = multiSel.some((m) => {
        if (m.type === "ep") return project.episodes.find((x) => x.id === m.id)?.status === "locked";
        if (m.type === "scene") return project.episodes.some((e) =>
            e.scenes.find((x) => x.id === m.id)?.status === "locked");
        return shotsAll.find(({ shot: s }) => s.id === m.id)?.shot.status === "locked";
    });
    askDelete(`批量删除已选 ${multiSel.length} 项`,
        `按顺序：${multiSel.map((m) => m.label).join(" → ")}。删集连带其场与镜、删场连带其镜，删后不能恢复。`,
        locked, () => {
            const ids = new Set(multiSel.map((m) => m.id));
            const next = mutate((p) => {
                p.episodes = p.episodes.filter((e) => !ids.has(e.id));
                for (const e of p.episodes) {
                    e.scenes = e.scenes.filter((sc) => !ids.has(sc.id));
                    for (const sc of e.scenes) sc.shots = sc.shots.filter((s) => !ids.has(s.id));
                }
            }, `批量删除 ${multiSel.length} 项`);
            setMultiSel([]);
            fixSelectionAfterDelete(next); setNotice("已批量删除所选");
        });
};
const addAsset = (kind: AssetKind) => {
const a: Asset = { id: uid(), kind, name: `新${ASSET_KIND_LABEL[kind]}`, status: "draft",
summary: "", detail: "", updatedAt: now()};
mutate((p) => { p.assets.push(a);}, `新建资产 ${a.name}`);
setAssetId(a.id); setTab("assets");
};

// 左栏折叠区跳转
const goAssetKind = (kind: AssetKind) => {
setTab("assets");
setTimeout(() => document.querySelector(`[data-asset-kind="${kind}"]`)?.scrollIntoView({ behavior: "smooth", block: "start"}), 60);
};
const goNeedsReview = () => {
const hit = shotsAll.find(({ shot: x}) => x.needsReview);
if (!hit) { setNotice("没有需复核的镜"); return;}
selectEpScene(hit.ep.id, hit.scene.id); setShotId(hit.shot.id); setTab("shots");
};
const goHistory = (what: string) => {
const shotHit = shotsAll.find(({ shot: x}) => what.includes(`镜 ${x.no}`) || what.includes(`镜${x.no}`));
if (shotHit) { selectEpScene(shotHit.ep.id, shotHit.scene.id); setShotId(shotHit.shot.id); setTab("shots"); return;}
const assetHit = project.assets.find((a) => what.includes(a.name));
if (assetHit) { setAssetId(assetHit.id); goAssetKind(assetHit.kind); return;}
const epHit = project.episodes.find((e) => what.includes(`第 ${e.no} 集`) || what.includes(`第${e.no}集`));
if (epHit) { selectEpScene(epHit.id); setTab("script"); return;}
if (what.includes("资产")) { setTab("assets"); return;}
setTab("board");
};

// ---- 导入导出 ----
const onImportFile = async (file: File) => {
const text = await file.text();
let p: ScriptProject | null = null;
if (file.name.endsWith(".json") || file.name.endsWith(".everscript")) {
try { p = validateProject(JSON.parse(text));} catch { p = null;}
if (!p) { setNotice("JSON 工程包解析失败，没导入"); return;}
} else p = importMarkdown(text);
setProject(p); setView("desk"); pushProjectUrl(p.id);
const e = p.episodes[0]; const s = e?.scenes.find((x) => x.shots.length)?? e?.scenes[0];
setEpId(e?.id?? null); setExpandedEpId(e?.id?? null); setSceneId(s?.id?? null); setShotId(s?.shots[0]?.id?? null);
setNotice(`已导入《${p.name}》：${p.episodes.length} 集`);
};
const loadSample = () => {
const p = sampleProject();
setProject(p); setView("desk"); pushProjectUrl(p.id);
const e = p.episodes[0]; const s = e.scenes[2];
setEpId(e.id); setExpandedEpId(e.id); setSceneId(s.id); setShotId(s.shots[1].id); setAssetId(p.assets[0]?.id?? null); setTab("shots");
setNotice("示例已载入（仅演示，不代表大纲/武器定版）");
};

    const openProject = (p: ScriptProject) => {
        setActiveId(p.id); setView("desk"); pushProjectUrl(p.id);
        const e = p.episodes[0]; const sc = e?.scenes.find((x) => x.shots.length) ?? e?.scenes[0];
        setEpId(e?.id ?? null); setExpandedEpId(e?.id ?? null);
        setSceneId(sc?.id ?? null); setShotId(sc?.shots[0]?.id ?? null); setAssetId(null);
    };
    const createScript = () => {
        const p = createProject(newName.trim() || "未命名剧本");
        p.episodes = [newEpisode("1")];
        setProjects((prev) => [...prev, p]); setNewName(""); openProject(p);
        setNotice(`已新建《${p.name}》，在对话区选起点卡开工`);
    };
    const projStats = (p: ScriptProject) => {
        const shots = allShots(p);
        const pending = shots.filter(({ shot: x }) => x.status === "review").length
            + p.assets.filter((a) => a.status === "review").length
            + p.pendingDrafts.filter((d) => d.state === "pending").length;
        const totalUnits = shots.length + p.assets.length;
        const lockedUnits = shots.filter(({ shot: x }) => x.status === "locked").length
            + p.assets.filter((a) => a.status === "locked").length;
        const progress = totalUnits ? Math.round(lockedUnits / totalUnits * 100) : 0;
        const status: Status = pending ? "review" : totalUnits && progress === 100 ? "locked" : "draft";
        return { shots: shots.length, pending, progress, status };
    };
    const libList = projects.filter((p) => {
        const st = projStats(p);
        if (libFilter === "archived") return !!archived[p.id];
        if (archived[p.id]) return false;
        if (libFilter === "pending") return st.pending > 0;
        if (libFilter === "locked") return st.status === "locked";
        if (libFilter === "doing") return st.status !== "locked";
        return true;
    });


    const approveDraft = (d: PendingDraft) => {
        mutate((p) => {
            const dd = p.pendingDrafts.find((x) => x.id === d.id);
            if (dd) dd.state = "approved";
            const a = d.action;
            if (!a && d.targetShotId && d.promptKind) {
                for (const { shot: s } of allShots(p)) if (s.id === d.targetShotId) {
                    const list = s.prompts[d.promptKind];
                    list.push({ id: uid(), version: (list[list.length - 1]?.version ?? 0) + 1,
                        text: d.text, author: d.author, status: "review", createdAt: now() });
                }
            }
            if (a?.type === "shots" || a?.type === "script") {
                const e = p.episodes.find((x) => x.no === a.episodeNo)
                    ?? p.episodes.find((x) => x.id === d.targetEpId) ?? p.episodes[0];
                const sc = e?.scenes.find((x) => x.no === a.sceneNo)
                    ?? e?.scenes.find((x) => x.id === d.targetSceneId) ?? e?.scenes[0];
                if (e && sc && a.type === "shots") {
                    for (const item of a.shots) {
                        const s = newShot(item.no || String(allShots(p).length + 1).padStart(2, "0"));
                        Object.assign(s, { status: "review" as Status,
                            shotSize: item.shotSize, camera: item.camera,
                            durationSec: item.durationSec, action: item.action,
                            dialogue: item.dialogue,
                            scriptText: item.scriptText || item.action,
                            assetRefs: item.assets
                                .map((name) => p.assets.find((x) => x.name === name)?.id)
                                .filter((x): x is string => !!x) });
                        sc.shots.push(s);
                    }
                }
                if (e && sc && a.type === "script") {
                    sc.script = a.text; sc.status = "review";
                    sc.shots.forEach((sh) => { if (sh.status === "locked") sh.needsReview = true; });
                }
            }
            if (a?.type === "asset") {
                const exist = p.assets.find((x) => x.name === a.name);
                if (exist) Object.assign(exist, { kind: a.kind, summary: a.summary,
                    detail: a.detail, status: "review" as Status, updatedAt: now() });
                else p.assets.push({ id: uid(), kind: a.kind, name: a.name,
                    status: "review", summary: a.summary, detail: a.detail, updatedAt: now() });
            }
            if (a?.type === "prompt") {
                const hit = allShots(p).find(({ shot: s }) => s.no === a.shotNo)
                    ?? allShots(p).find(({ shot: s }) => s.id === d.targetShotId);
                if (hit) {
                    const list = hit.shot.prompts[a.kind];
                    list.push({ id: uid(), version: (list[list.length - 1]?.version ?? 0) + 1,
                        text: a.text, author: d.author, status: "review", createdAt: now() });
                }
            }
        }, `批准 ${d.author} ${d.action ? ACTION_LABEL[d.action.type] : "待审稿"}`);
        setNotice(d.action?.type === "shots"
            ? "已批准，镜卡进分镜页签（待审，定版仍由你拍）"
            : d.action?.type === "prompt"
            ? "已批准，提示词进该镜详情四页签（待审，定版仍由你拍）"
            : "已批准并落正文（待审，定版仍由你拍）");
    };
    const rejectDraft = (d: PendingDraft) => mutate((p) => {
        const dd = p.pendingDrafts.find((x) => x.id === d.id);
        if (dd) dd.state = "rejected";
    }, `驳回 ${d.author} 待审稿`);

    const boardCols: { title: string; items: { key: string; title: string; meta: string; go: () => void; draftId?: string }[] }[] = [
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
                key: d.id, draftId: d.id,
                title: `${d.author} ${d.action ? ACTION_LABEL[d.action.type] : "待审稿"}`,
                meta: d.context, go: () => setTab("board") })),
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


    // @ 选择器：审稿对象 / 技能 / 资产 / 集场镜引用，可多选上芯片随消息发送
    interface AtOption { mention: Mention; group: string; sub: string }
    const atOptions: AtOption[] = [
        ...enabledContacts.map((c) => ({ group: "审稿对象", sub: `${c.role || "对话对象"} · 选谁审就发给谁并置待审`,
            mention: { type: "review" as const, id: c.id, label: `@${c.name} 审稿` } })),
        ...(modelSel.text ? [{ group: "审稿对象", sub: "宿主渠道文本模型出稿进待审",
            mention: { type: "review" as const, id: "model", label: "@文本模型 审稿" } }] : []),
        ...project.assets.map((a) => ({ group: "资产引用", sub: `${ASSET_KIND_LABEL[a.kind]} · ${STATUS_LABEL[a.status]}`,
            mention: { type: "asset" as const, id: a.id, label: `@资产 ${a.name}` } })),
        ...project.episodes.flatMap((e) => e.scenes.map((sc) => ({ group: "场引用",
            sub: `第 ${e.no} 集 · ${sc.shots.length} 镜`,
            mention: { type: "scene" as const, id: sc.id, label: `@场 ${sc.no} ${sc.title}` } }))),
        ...shotsAll.map(({ ep: e, scene: sc, shot: s }) => ({ group: "镜引用",
            sub: `第 ${e.no} 集 ${sc.no} · ${s.shotSize} · ${s.action.slice(0, 20)}`,
            mention: { type: "shot" as const, id: s.id, label: `@镜 ${s.no}` } })),
        ...SKILL_GROUPS.flatMap((g) => g.items.map((it) => ({ group: `技能 · ${g.cat}`, sub: it.desc,
            mention: { type: "skill" as const, id: it.id, label: `@技能 ${it.name}` } }))),
    ].filter((o) => !atQuery || `${o.mention.label}${o.sub}`.toLowerCase().includes(atQuery.toLowerCase()));
    const pickMention = (o: AtOption) => {
        const m = o.mention;
        setMentions((prev) => prev.some((x) => x.type === m.type && x.id === m.id) ? prev
            : m.type === "review" ? [...prev.filter((x) => x.type !== "review"), m] : [...prev, m]);
        if (m.type === "skill") {
            const g = SKILL_GROUPS.find((x) => x.items.some((it) => it.id === m.id));
            const it = g?.items.find((x) => x.id === m.id);
            if (g && it) setSelSkill({ ...it, cat: g.cat });
        }
        if (m.type === "shot") {
            const hit = shotsAll.find(({ shot: s }) => s.id === m.id);
            if (hit) { selectEpScene(hit.ep.id, hit.scene.id); setShotId(hit.shot.id); }
        }
        if (m.type === "scene") {
            const e = project.episodes.find((x) => x.scenes.some((sc) => sc.id === m.id));
            if (e) selectEpScene(e.id, m.id);
        }
        setChatInput((v) => v.replace(/(^|\s)@[^\s@]*$/, "$1"));
        setAtOpen(false); setAtQuery(""); setAtIndex(0);
    };
    const onChatInputChange = (v: string) => {
        setChatInput(v);
        const m = v.match(/(?:^|\s)@([^\s@]*)$/);
        if (m) { setAtOpen(true); setAtQuery(m[1]); setAtIndex(0); }
        else setAtOpen(false);
    };
    // 快捷键：Ctrl+K 新对话、Alt+1/2/3/4 切页签、Ctrl+/ 或 ? 说明、Esc 关弹窗；
    // 输入框聚焦时字母类不误触，输入法组字中不触发。
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.isComposing || view !== "desk") return;
            const el = e.target as HTMLElement;
            const typing = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
                e.preventDefault(); switchRightTab("chat"); newSession(); return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key === "/") {
                e.preventDefault(); setShowKeys((v) => !v); return;
            }
            if (e.altKey && ["1", "2", "3", "4"].includes(e.key)) {
                e.preventDefault();
                setTab((["script", "shots", "assets", "board"] as Tab[])[Number(e.key) - 1]); return;
            }
            if (typing) return;
            if (e.key === "?") { e.preventDefault(); setShowKeys((v) => !v); }
            if (e.key === "/") { e.preventDefault(); switchRightTab("chat"); setToolPanel("skills"); }
            if (e.key === "Escape") { setShowKeys(false); setToolPanel(null); setSessMenuOpen(false); setAtOpen(false); }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [view, curSession, project.id, chatTarget.id]);

    const lastMsg = chat[chat.length - 1];
    const awaiting = chatOnline === true && lastMsg?.role === "user";
    const awaitingLong = awaiting && Date.now() / 1000 - lastMsg.ts > 60;

    const deleteProject = () => {
        if (!deleteTarget) return;
        const id = deleteTarget.id;
        setProjects((prev) => {
            const rest = prev.filter((x) => x.id !== id);
            return rest.length ? rest : [createProject("未命名项目")];
        });
        setArchived((prev) => { const next = { ...prev }; delete next[id]; return next; });
        setSessions((prev) => prev.filter((x) => x.projectId !== id));
        if (activeId === id) setActiveId(null);
        setDeleteTarget(null); setDeleteNameInput(""); setDeleteLockedOk(false);
        setNotice(`已删除剧本《${deleteTarget.name}》`);
    };

    if (view === "overview") return (
        <div className="everscript-root">
            <div className="es-overview">
                <div className="es-ov-head">
                    <div><h1>剧本创作</h1><p>全部剧本项目 · 点卡进入该剧的集 / 场 / 镜工作台</p></div>
                    <div className="es-ov-actions">
                        <input value={newName} placeholder="新剧名（可空）" aria-label="新剧名"
                            onChange={(e) => setNewName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") createScript(); }} />
                        <button className="es-primary" onClick={createScript}><Plus size={14} />新建剧本</button>
                        <button onClick={() => importRef.current?.click()}><Upload size={13} />导入剧本</button>
                        <button onClick={loadSample}>载入示例</button>
                        <input ref={importRef} type="file" accept=".md,.markdown,.json,.everscript" className="es-hidden"
                            onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); e.target.value = ""; }} />
                    </div>
                </div>
                <div className="es-ov-filters" role="tablist" aria-label="剧本筛选">
                    {([["all", "全部"], ["doing", "进行中"], ["pending", "待我拍板"], ["locked", "已定版"], ["archived", "已归档"]] as [LibFilter, string][]).map(([f, label]) => (
                        <button key={f} role="tab" aria-selected={libFilter === f}
                            className={libFilter === f ? "es-on-pill" : ""} onClick={() => setLibFilter(f)}>{label}</button>
                    ))}
                </div>
                <div className="es-ov-grid">
                    {libList.map((p, i) => { const st = projStats(p); return (
                        <article key={p.id} className="es-ov-card" onClick={() => openProject(p)}
                            tabIndex={0} role="button" aria-label={`打开《${p.name}》`}
                            onKeyDown={(e) => { if (e.key === "Enter") openProject(p); }}>
                            <div className={`es-ov-cover es-cover-${i % 4}`}><b>{p.name}</b></div>
                            <div className="es-ov-body">
                                <div className="es-ov-tags">
                                    <span className={badgeCls(st.status)}>{archived[p.id] ? "已归档" : st.pending ? "待拍板" : STATUS_LABEL[st.status]}</span>
                                    {p.arcs[0] && <span className="es-badge">{p.arcs[0].title}</span>}
                                </div>
                                <p>{p.episodes.length} 集 · {st.shots} 镜 · 资产 {p.assets.length}
                                    {st.pending ? ` · 待拍板 ${st.pending}` : " · 待拍板：无"}</p>
                                <div className="es-ov-bar"><i style={{ width: `${st.progress}%` }} /></div>
                                <div className="es-ov-foot"><span>进度 {st.progress}% · {p.updatedAt.slice(0, 10)} 更新</span>
                                    <span className="es-ov-acts">
                                    <button onClick={(e) => { e.stopPropagation();
                                        setArchived((prev) => ({ ...prev, [p.id]: !prev[p.id] })); }}>
                                        {archived[p.id] ? "取消归档" : "归档"}</button>
                                    <button className="es-ov-del" aria-label={`删除剧本《${p.name}》`} title="删除这个剧本项目"
                                        onClick={(e) => { e.stopPropagation(); setDeleteNameInput(""); setDeleteLockedOk(false);
                                            setDeleteTarget({ id: p.id, name: p.name, locked: st.status === "locked" }); }}>
                                        <Trash2 size={13} />删除</button></span></div>
                            </div>
                        </article>); })}
                    <button className="es-ov-new" onClick={createScript}>
                        <Plus size={30} /><b>新建剧本</b><span>从点子、上传剧本或爆款拆解开始</span>
                    </button>
                </div>
                {!libList.length && <p className="es-empty">这个筛选下还没有剧本。</p>}
            </div>
            {deleteTarget && (
                <div className="es-keys-backdrop" onClick={() => setDeleteTarget(null)}>
                    <div className="es-keys es-confirm" role="alertdialog" aria-label={`删除剧本《${deleteTarget.name}》`}
                        onClick={(e) => e.stopPropagation()}>
                        <div className="es-keys-head"><b>删除剧本《{deleteTarget.name}》？</b>
                            <button onClick={() => setDeleteTarget(null)} aria-label="取消删除"><X size={14} /></button></div>
                        <p className="es-confirm-body">将删除该剧全部集 / 场 / 镜、资产、提示词与对话记录，不可恢复。归档只是收起，删除是彻底移除。</p>
                        {deleteTarget.locked && <p className="es-confirm-body">这是已定版项目，删除后定版内容一并消失。</p>}
                        <label className="es-confirm-locked">输入剧名「{deleteTarget.name}」确认
                            <input value={deleteNameInput} aria-label="输入剧名确认删除"
                                onChange={(e) => setDeleteNameInput(e.target.value)} /></label>
                        {deleteTarget.locked && (
                            <label className="es-confirm-locked">
                                <input type="checkbox" checked={deleteLockedOk}
                                    onChange={(e) => setDeleteLockedOk(e.target.checked)} />
                                这是已定版项目，我确认删除</label>
                        )}
                        <div className="es-row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
                            <button onClick={() => setDeleteTarget(null)}>取消</button>
                            <button className="es-danger-btn"
                                disabled={deleteNameInput.trim() !== deleteTarget.name || (deleteTarget.locked && !deleteLockedOk)}
                                onClick={deleteProject}><Trash2 size={13} />确认删除</button>
                        </div>
                    </div>
                </div>
            )}
            {notice && <div className="es-notice">{notice}</div>}
        </div>
    );

    return (
        <div className="everscript-root">
            <header className="es-topbar">
                <div className="es-menu-wrap" onKeyDown={(e) => { if (e.key === "Escape") setMenuOpen(false); }}>
                    <button className="es-menu-btn" aria-label="工作台菜单" aria-expanded={menuOpen}
                        onClick={() => setMenuOpen((o) => !o)}><Menu size={16} /></button>
                    {menuOpen && <>
                        <button className="es-menu-backdrop" aria-label="关闭菜单" onClick={() => setMenuOpen(false)} />
                        <div className="es-menu" role="menu">
                            <button role="menuitem" onClick={() => { setMenuOpen(false); setView("overview"); pushProjectUrl(null); }}>
                                <ArrowLeft size={14} />全部剧本</button>
                            <button role="menuitem" onClick={() => { window.location.assign("/"); }}>
                                <Home size={14} />主页</button>
                            <div className="es-menu-sep" />
                            <button role="menuitem" onClick={() => { setMenuOpen(false); loadSample(); }}>载入示例</button>
                            <button role="menuitem" onClick={() => { setMenuOpen(false); importRef.current?.click(); }}>
                                <Upload size={14} />导入剧本</button>
                            <button role="menuitem" onClick={() => { setMenuOpen(false);
                                download(`${project.name}.md`, exportMarkdown(project), "text/markdown;charset=utf-8"); }}>
                                <Download size={14} />导出 MD</button>
                            <button role="menuitem" onClick={() => { setMenuOpen(false);
                                download(`${project.name}.everscript.json`, JSON.stringify(project, null, 2), "application/json"); }}>
                                <Download size={14} />导出工程</button>
                            {ep && ep.status !== "review" && ep.status !== "locked" && <>
                                <div className="es-menu-sep" />
                                <button role="menuitem" title="手动把本集标为待审；审稿在对话里说「审一下这集」即可"
                                    onClick={() => { setMenuOpen(false);
                                        mutate((p) => { const e = p.episodes.find((x) => x.id === ep.id); if (e) e.status = "review"; },
                                            `第 ${ep.no} 集手动标待审`); setNotice(`第 ${ep.no} 集已标待审；对话里说「审一下这集」我来审`); }}>
                                    标记本集待审</button>
                            </>}
                            {ep?.status === "review" && <>
                                <div className="es-menu-sep" />
                                <button role="menuitem" title="撤回本集审质量，回到草稿（已发出的消息撤不回，意见回来也只作参考）"
                                    onClick={() => { setMenuOpen(false);
                                        mutate((p) => { const e = p.episodes.find((x) => x.id === ep.id); if (e) e.status = "draft"; },
                                            `第 ${ep.no} 集撤回审质量`); setNotice(`第 ${ep.no} 集已撤回审质量，回到草稿`); }}>
                                    <Undo2 size={14} />撤回审质量</button>
                            </>}
                        </div>
                    </>}
                </div>
                <button onClick={() => { setView("overview"); pushProjectUrl(null); }} title="返回全部剧本"><ArrowLeft size={13} />全部剧本</button>
                <div className="es-brand">EverScript <span>剧本创作</span></div>
                <input className="es-proj-name" value={project.name} aria-label="项目名"
                    onChange={(e) => mutate((p) => { p.name = e.target.value; })} />
                {ep && <span className="es-cur-ep">当前 <b>第 {ep.no} 集《{ep.title}》</b><span className={badgeCls(ep.status)}>{STATUS_LABEL[ep.status]}</span></span>}
                <div className="es-spacer" />
                <div className="es-conn"><span className={`es-dot${chatOnline ? "" : " es-off"}`} />
                    {chatTarget.name} {chatOnline === null ? "连接中…" : chatOnline ? "已连接" : "未连接"}</div>
                <input ref={importRef} type="file" accept=".md,.markdown,.json,.everscript" className="es-hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); e.target.value = ""; }} />
            </header>

            <div className="es-flow" aria-label="制作流程">
                {["剧本", "分镜", "提示词", "导出生成", "回填入选", "送剪辑"].map((label, i) => {
                    const cur = tab === "script" ? 0 : tab === "shots" ? 1 : tab === "assets" ? 2 : 2;
                    return <span key={label} className={`es-flow-step${i === cur ? " es-cur" : i < cur ? " es-done" : ""}`}>
                        <i>{i < cur ? "✓" : i + 1}</i>{label}</span>;
                })}
                {pendingCount > 0 && <span className="es-flow-pending">待你批准 {pendingCount}</span>}
            </div>

            <div className="es-tabbar">
                <nav className="es-tabs" role="tablist" aria-label="剧本创作页签">
                    {([["script", "剧本"], ["shots", "分镜"], ["assets", "资产"], ["board", "制片看板"]] as [Tab, string][]).map(([t, label]) => (
                        <button key={t} role="tab" aria-selected={tab === t}
                            className={`es-tab${tab === t ? " es-active" : ""}`} onClick={() => setTab(t)}>
                            {label}<span className={`es-cnt${t === "board" && pendingCount ? " es-cnt-gold" : ""}`}>（{t === "script" ? project.episodes.length
                                : t === "shots" ? scene?.shots.length ?? 0
                                : t === "assets" ? project.assets.length : pendingCount}）</span>
                        </button>
                    ))}
                </nav>
                <div className="es-tab-actions">
                    {tab === "script" && ep && <button onClick={addScene}><Plus size={12} />加场</button>}
                    {tab === "shots" && scene && <button onClick={addShot}><Plus size={12} />加镜</button>}
                    {tab === "assets" && (Object.keys(ASSET_KIND_LABEL) as AssetKind[]).map((k) => (
                        <button key={k} onClick={() => addAsset(k)}><Plus size={12} />{ASSET_KIND_LABEL[k].split(" ")[0]}</button>
                    ))}
                    {tab === "board" && <span className="es-tab-note">待拍板 {pendingCount} · 点卡片跳到对应镜/资产</span>}
                </div>
            </div>

            <div className="es-main">
                <aside className="es-left">
                    <div className="es-sec">集 / 场
                        {multiSel.length > 0 && <button className="es-danger-btn" onClick={deleteMulti}
                            title="批量删除已选集/场/镜"><Trash2 size={11} />批量删除（{multiSel.length}）</button>}
                        <button onClick={addEpisode}><Plus size={11} />加集</button></div>
                    <div className="es-eps">
                    {project.episodes.map((e) => {
                        const expanded = expandedEpId === e.id;
                        return (
                        <div key={e.id}>
                            <div className={`es-ep${ep?.id === e.id ? " es-active" : ""}${multiOrder("ep", e.id) >= 0 ? " es-multi" : ""}`} role="button" tabIndex={0}
                                aria-expanded={expanded} title={`第 ${e.no} 集《${e.title}》（Ctrl+点击多选，Shift+点击连选）`}
                                onClick={(ev) => {
                                    const item: MultiSel = { type: "ep", id: e.id, label: `第${e.no}集` };
                                    if (ev.ctrlKey || ev.metaKey) { multiAnchorRef.current.ep = e.id; toggleMulti(item); }
                                    else if (ev.shiftKey) rangeMulti(project.episodes.map((x) =>
                                        ({ type: "ep" as const, id: x.id, label: `第${x.no}集` })),
                                        multiAnchorRef.current.ep, e.id);
                                    else { setMultiSel([]); multiAnchorRef.current.ep = e.id; toggleEp(e.id); }
                                }}
                                onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleEp(e.id); } }}>
                                <ChevronRight size={14} className={`es-chev${expanded ? " es-open" : ""}`} />
                                <span className="es-tt">第 {e.no} 集《{e.title}》
                                    <span className="es-meta">{project.arcs.find((a) => a.id === e.arcId)?.title ?? "未分篇"} · {e.scenes.reduce((n, s) => n + s.shots.length, 0)} 镜</span>
                                </span>
                                {multiOrder("ep", e.id) >= 0 &&
                                    <span className="es-multi-no">{multiOrder("ep", e.id) + 1}</span>}
                                <span className={badgeCls(e.status)}>{STATUS_LABEL[e.status]}</span>
                                <button className="es-del-btn" aria-label={`删除第 ${e.no} 集`} title="删除这一集"
                                    onClick={(ev) => { ev.stopPropagation(); deleteEpisode(e.id); }}>
                                    <Trash2 size={13} /></button>
                            </div>
                            <div className={`es-scenes${expanded ? " es-open" : ""}`} aria-hidden={!expanded}>
                                <div className="es-scenes-in">
                                {e.scenes.map((s) => (
                                    <div key={s.id} className={`es-scene${ep?.id === e.id && scene?.id === s.id ? " es-active" : ""}${multiOrder("scene", s.id) >= 0 ? " es-multi" : ""}`}
                                        title={`${s.no} ${s.title}（Ctrl+点击多选，Shift+点击连选）`}
                                        onClick={(ev) => {
                                            const item: MultiSel = { type: "scene", id: s.id, label: `${s.no}场` };
                                            if (ev.ctrlKey || ev.metaKey) { multiAnchorRef.current.scene = s.id; toggleMulti(item); }
                                            else if (ev.shiftKey) rangeMulti(e.scenes.map((x) =>
                                                ({ type: "scene" as const, id: x.id, label: `${x.no}场` })),
                                                multiAnchorRef.current.scene, s.id);
                                            else { setMultiSel([]); multiAnchorRef.current.scene = s.id; selectEpScene(e.id, s.id); }
                                        }}>
                                        {multiOrder("scene", s.id) >= 0 &&
                                            <span className="es-multi-no">{multiOrder("scene", s.id) + 1}</span>}
                                        <span className="es-st">{s.no} {s.title}</span><span className="es-n">{s.shots.length} 镜</span>
                                        <span className={badgeCls(s.status)}>{STATUS_LABEL[s.status]}</span>
                                        <button className="es-del-btn" aria-label={`删除场 ${s.no}`} title="删除这一场"
                                            onClick={(ev) => { ev.stopPropagation(); deleteScene(e.id, s.id); }}>
                                            <Trash2 size={12} /></button>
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
                            <button className="es-arow es-click" key={k} onClick={() => goAssetKind(k)}
                                title={`跳到资产页「${ASSET_KIND_LABEL[k]}」分组`}><span>{ASSET_KIND_LABEL[k]}</span>
                                <b>{project.assets.filter((a) => a.kind === k).length}</b></button>
                        ))}
                        <div className="es-sec" style={{ paddingTop: 10 }}>待我拍板</div>
                        <button className="es-arow es-click" onClick={() => setTab("board")} title="跳到制片看板待我审列">
                            <span>待审镜 / 资产 / 对照稿</span><b className="es-gold">{pendingCount}</b></button>
                        <button className="es-arow es-click" onClick={goNeedsReview} title="跳到第一面需复核镜">
                            <span>需复核镜</span>
                            <b className="es-gold">{shotsAll.filter(({ shot: s }) => s.needsReview).length}</b></button>
                        {project.history.length > 0 && <>
                            <div className="es-sec" style={{ paddingTop: 10 }}>最近变更</div>
                            {project.history.slice(0, 6).map((h, i) => (
                                <button className="es-arow es-click" key={i} onClick={() => goHistory(h.what)}
                                    title="定位到对应集/场/镜/资产"><span>{h.what}</span></button>))}
                        </>}
                    </details>
                </aside>

                <section className="es-center">
                    <div className="es-work">
                        {!loaded && <div className="es-empty">加载中…</div>}
                        {loaded && !ep && (tab === "script" || tab === "shots") && <div className="es-empty">还没有集。点左上「加集」，或「载入示例」看《归途》第 1 集示例，或导入 Markdown 大纲。</div>}

                        {tab === "script" && ep && scene && (
                            <div className="es-script">
                                <div className="es-slug">{scene.no} {scene.title}</div>
                                <textarea rows={14} value={scene.script} placeholder="这一场的剧本正文。选中一句去右侧对话栏让 Cooper 改，结果先进待审对照，不覆盖原文。"
                                    onChange={(e) => mutate((p) => {
                                        const s = p.episodes.find((x) => x.id === ep.id)?.scenes.find((x) => x.id === scene.id);
                                        if (s) s.script = e.target.value;
                                    })} />
                                <p className="es-note">场状态：{scene.status === "review" ? "待你批准" : STATUS_LABEL[scene.status]}。剧本改动只标下游镜需复核，不静默覆盖已定版分镜。</p>
                                <div className="es-row">
                                    {scene.status === "review" && <button onClick={() => { mutate((p) => {
                                            const s = p.episodes.find((x) => x.id === ep.id)?.scenes.find((x) => x.id === scene.id);
                                            if (s) s.status = "draft";
                                        }, `场 ${scene.no} 撤回待批准`); setNotice(`场 ${scene.no} 已撤回待批准，回到草稿`); }}><Undo2 size={13} />撤回待批准</button>}
                                    <span className="es-note">改稿在右侧对话栏说，产出进制片看板待你批准；请人审质量用对话里 @ 选审稿对象。</span>
                                </div>
                            </div>
                        )}

                        {tab === "shots" && scene && ep && <>
                            <div className="es-scene-head">
                                <b>{scene.no} {scene.title}</b>
                                <span className="es-chip">本场 {scene.shots.length} 镜 · 约 {scene.shots.reduce((n, x) => n + x.durationSec, 0)} 秒</span>
                                <span style={{ flex: 1 }} />
                                <span className="es-note">点复制，提示词进剪贴板，去即梦/可灵粘贴；引用资产按小字清单上传正本图。</span>
                                <span className="es-more-wrap">
                                    <button aria-haspopup="menu" aria-expanded={moreMenu} onClick={() => setMoreMenu((v) => !v)}>更多 ▾</button>
                                    {moreMenu && <span className="es-more-menu" role="menu">
                                        <button role="menuitem" onClick={() => { setMoreMenu(false); setPackScope("scene"); setPackModal("scene"); }}>
                                            导出本场提示词包<small>整场备份，下载 .md / JSON</small></button>
                                        <button role="menuitem" onClick={() => { setMoreMenu(false); setPackScope("episode"); setPackModal("episode"); }}>
                                            导出整集提示词包<small>整集备份或发给别人协作</small></button>
                                    </span>}
                                </span>
                            </div>
                            {scene.shots.length === 0
                                ? <div className="es-empty">这一场还没有镜。点右上「加镜」手工拆，或在右侧对话栏让 Cooper 拆（结果先进待审）。</div>
                                : scene.shots.map((s) => {
                                    const miss = unfinalizedRefs(project, s);
                                    const sel = s.candidates.find((c) => c.selected);
                                    return (
                                        <article key={s.id} role="button" tabIndex={0} aria-selected={shot?.id === s.id}
                                            aria-label={`镜 ${s.no}，点选看右栏详情`}
                                            className={`es-shot${shot?.id === s.id ? " es-sel" : ""}${s.status === "locked" ? " es-locked" : ""}${multiOrder("shot", s.id) >= 0 ? " es-multi" : ""}`}
                                            onClick={(ev) => {
                                                const item: MultiSel = { type: "shot", id: s.id, label: `镜${s.no}` };
                                                if (ev.ctrlKey || ev.metaKey) { multiAnchorRef.current.shot = s.id; toggleMulti(item); }
                                                else if (ev.shiftKey) rangeMulti(scene.shots.map((x) =>
                                                    ({ type: "shot" as const, id: x.id, label: `镜${x.no}` })),
                                                    multiAnchorRef.current.shot, s.id);
                                                else { multiAnchorRef.current.shot = s.id; selectShot(s.id); }
                                            }}
                                            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectShot(s.id); } }}>
                                            <div className="es-thumb"><span className="es-cap">{sel ? `已入选：${sel.label}` : "首帧待生成"}</span></div>
                                            <div className="es-shot-body">
                                                <div className="es-shot-head">
                                                    <span className="es-shot-no">镜 {s.no}</span>
                                                    {multiOrder("shot", s.id) >= 0 &&
                                                        <span className="es-multi-no">{multiOrder("shot", s.id) + 1}</span>}
                                                    <span className="es-spec">{s.shotSize} · {s.camera} · {s.durationSec} 秒</span>
                                                    <span className={badgeCls(s.status)}>{STATUS_LABEL[s.status]}</span>
                                                    {s.needsReview && <span className="es-badge es-warn">需复核</span>}
                                                    {s.sentToEdit && <span className="es-badge es-locked">已送剪辑</span>}
                                                    <button className="es-del-btn" aria-label={`删除镜 ${s.no}`} title="删除这一镜"
                                                        onClick={(ev) => { ev.stopPropagation(); deleteShot(s.id); }}>
                                                        <Trash2 size={13} /></button>
                                                </div>
                                                <p className="es-act">{s.action || "（动作未填）"}</p>
                                                {s.dialogue && <p className="es-line">{s.dialogue}</p>}
                                                <div className="es-chips"><span className="es-note">引用资产</span>
                                                    {s.assetRefs.map((id) => {
                                                        const a = assetById(project, id);
                                                        if (!a) return <span key={id} className="es-chip es-miss">引用已失效</span>;
                                                        return <span key={id} className={`es-chip${a.status !== "locked" ? " es-miss" : ""}`}>
                                                            {ASSET_KIND_LABEL[a.kind].split(" ")[0]} <b>{a.name}</b>{a.status !== "locked" ? ` · ${STATUS_LABEL[a.status]}未定版` : ""}</span>;
                                                    })}
                                                    {miss.length > 0 && <span className="es-chip es-miss">审阅门：{miss.map((a) => a.name).join("、")}未定版，下游不可定版</span>}
                                                </div>
                                            </div>
                                            <div className="es-shot-side" onClick={(ev) => ev.stopPropagation()}>
                                                <button className="es-primary" disabled={miss.length > 0 || !latestPrompt(s, "firstFrame")}
                                                    title={miss.length ? `先定版：${miss.map((a) => a.name).join("、")}` : "复制首帧提示词（末尾带引用资产名）"}
                                                    onClick={() => void copyShotPrompt(s, "firstFrame")}>复制首帧提示词</button>
                                                <button className="es-primary" disabled={miss.length > 0 || !latestPrompt(s, "video")}
                                                    title={miss.length ? `先定版：${miss.map((a) => a.name).join("、")}` : "复制视频提示词（末尾带引用资产名）"}
                                                    onClick={() => void copyShotPrompt(s, "video")}>复制视频提示词</button>
                                                {miss.length > 0
                                                    ? <button onClick={() => { setAssetId(miss[0].id); setTab("assets"); }}>去资产定版</button>
                                                    : <button onClick={() => { selectShot(s.id); setRightTab("detail");
                                                        setClosedSec((c) => ({ ...c, "shot-cands": false }));
                                                        setTimeout(() => document.getElementById("es-cands")?.scrollIntoView({ behavior: "smooth", block: "center" }), 80); }}>回填候选</button>}
                                                <div className={`es-shot-state${miss.length ? " es-warn-t" : sel ? " es-ok-t" : ""}`}>
                                                    {miss.length ? "引用未定版资产，先定版再复制" : sel ? "提示词已定版 · 已入选" : s.candidates.length ? `候选 ${s.candidates.length} · 未入选` : "待复制生成"}</div>
                                            </div>
                                        </article>
                                    );
                                })}
                        </>}

                        {tab === "assets" && (
                            project.assets.length === 0
                                ? <div className="es-empty">资产库为空。人物先小传/妆造卡、后生成，设计在前。用右上按钮建正本，镜里只引用。</div>
                                : <>
                                    <div className="es-sortbar">
                                        <span>排序</span>
                                        <div className="es-seg">
                                        {(Object.keys(ASSET_SORT_LABEL) as AssetSort[]).map((mode) => (
                                            <button key={mode} className={assetSort === mode ? "es-on" : ""}
                                                aria-pressed={assetSort === mode}
                                                onClick={() => changeAssetSort(mode)}>{ASSET_SORT_LABEL[mode]}</button>
                                        ))}
                                        </div>
                                        <span className="es-sort-note">{assetSort === "refs" ? "组内按被引用镜数从多到少" : assetSort === "status" ? "待审在前，定版靠后" : "最近改动的在前"}</span>
                                    </div>
                                    {(Object.keys(ASSET_KIND_LABEL) as AssetKind[])
                                        .filter((kind) => project.assets.some((a) => a.kind === kind))
                                        .map((kind) => (
                                        <section key={kind} className="es-agroup" data-asset-kind={kind}>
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
                                                        <button className="es-del-btn" aria-label={`删除资产 ${a.name}`} title="删除这个资产"
                                                            onClick={(ev) => { ev.stopPropagation(); deleteAsset(a.id); }}>
                                                            <Trash2 size={13} /></button>
                                                    </div>
                                                </div>))}</div>
                                        </section>
                                    ))}
                                </>
                        )}

                        {tab === "board" && (
                            <div className="es-board">
                                {boardCols.map((col) => (
                                    <div className="es-col" key={col.title}>
                                        <h4>{col.title} <span style={{ color: "var(--es-weak)" }}>{col.items.length}</span></h4>
                                        {col.items.length === 0 && <div className="es-empty">空</div>}
                                        {col.items.map((it) => {
                                            const d = it.draftId
                                                ? project.pendingDrafts.find((x) => x.id === it.draftId && x.state === "pending")
                                                : undefined;
                                            if (!d) return (
                                                <div className="es-bcard" key={it.key} onClick={it.go}>
                                                    {it.title}<div className="es-meta">{it.meta}</div>
                                                </div>
                                            );
                                            const open = !!expandedMsgs[`draft:${d.id}`];
                                            return (
                                                <div className="es-bcard es-draft-card" key={it.key}>
                                                    <button className="es-draft-head" aria-expanded={open}
                                                        onClick={() => setExpandedMsgs((prev) =>
                                                            ({ ...prev, [`draft:${d.id}`]: !prev[`draft:${d.id}`] }))}>
                                                        <span>{it.title}</span>
                                                        <span className="es-meta">{it.meta} · {new Date(d.createdAt).toLocaleString()} · {open ? "收起" : "展开看内容"}</span>
                                                    </button>
                                                    {open && <div className="es-draft-body">{d.text}</div>}
                                                    <div className="es-row" style={{ marginTop: 8 }}>
                                                        <button className="es-primary" onClick={() => approveDraft(d)}>
                                                            <Check size={13} />批准</button>
                                                        <button onClick={() => rejectDraft(d)}>
                                                            <X size={13} />驳回</button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </section>

                <aside className={`es-right${rightCollapsed ? " es-collapsed" : ""}`} ref={rightRef}
                style={{ width: rightCollapsed ? 44 : rightWidth }}>
                <div className="es-right-edge" role="separator" aria-orientation="vertical"
                    aria-label="拖动调整右栏宽度" title="拖动调整右栏宽度"
                    onPointerDown={dragRightEdge} />
                {rightCollapsed ? (
                    <div className="es-rail">
                        <button aria-label="展开右栏" title="展开右栏（详情 + 对话）" onClick={toggleRight}>
                            <PanelRightOpen size={16} /></button>
                        <button aria-label="展开对话" title="展开对话" onClick={() => { toggleRight(); switchRightTab("chat"); }}>
                            <MessageSquare size={16} /></button>
                    </div>
                ) : <>
                <div className="es-right-tabs" role="tablist" aria-label="右栏">
                    <button role="tab" aria-selected={rightTab === "detail"}
                        className={rightTab === "detail" ? "es-on" : ""} onClick={() => switchRightTab("detail")}>详情</button>
                    <button role="tab" aria-selected={rightTab === "chat"}
                        className={rightTab === "chat" ? "es-on" : ""} onClick={() => switchRightTab("chat")}>
                        对话{chatUnread && <span className="es-unread" aria-label="有新回复" />}</button>
                    <button className="es-collapse-btn" aria-label="收起右栏" title="收起右栏，给中栏让路"
                        onClick={toggleRight}><PanelRightClose size={15} /></button>
                </div>
                {rightTab === "detail" && <div className="es-detail">
                    {tab === "assets" ? (asset ? (
                        <>
                            <h3>{asset.name} <span className={badgeCls(asset.status)}>{STATUS_LABEL[asset.status]}</span></h3>
                            <p className="es-sub2">{ASSET_KIND_LABEL[asset.kind]}正本 · 被引用 {refCount(project, asset.id)} 镜 · 改动会把已定版引用镜标需复核</p>
                            {secHead("asset-basic", "基本信息")}
                            {!closedSec["asset-basic"] && <div className="es-fields">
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
                            </div>}
                            <div className="es-actions">
                                {asset.status === "review"
                                    ? <button onClick={() => { patchAsset({ status: "draft" }, `${asset.name} 撤回待批准`); setNotice(`${asset.name} 已撤回待批准，回到草稿`); }}><Undo2 size={13} />撤回待批准</button>
                                    : <button onClick={() => { patchAsset({ status: "review" }, `${asset.name} 标待我批准`); setNotice(`${asset.name} 已标待你批准`); }}>标待我批准</button>}
                                <button className="es-primary" onClick={() => patchAsset({ status: "locked" }, `${asset.name} 定版`)}>
                                    <Lock size={13} />定版并锁</button>
                                <button onClick={() => patchAsset({ status: "void" }, `${asset.name} 作废`)}>作废</button>
                                <button className="es-danger-btn" onClick={() => deleteAsset(asset.id)}>
                                    <Trash2 size={13} />删除资产</button>
                                <button onClick={() => setTab("shots")}>回当前镜</button>
                            </div>
                            <p className="es-note">定版只有你能拍。未定版资产被镜引用时镜卡红字警告，且该镜不能定版。</p>
                        </>
                    ) : <div className="es-empty">点一张资产卡看正本详情，或用页签行按钮新建正本。</div>)
                    : tab === "board" ? (
                        <>
                            <h3>制片看板</h3>
                            <p className="es-sub2">{ep ? `第 ${ep.no} 集《${ep.title}》· ` : ""}全项目进度</p>
                            <div className="es-spec-grid es-spec2">
                                <div className="es-spec"><div className="es-k">待我审</div><div className="es-v">{pendingCount}</div></div>
                                <div className="es-spec"><div className="es-k">需复核</div><div className="es-v">{shotsAll.filter(({ shot: x }) => x.needsReview).length}</div></div>
                                <div className="es-spec"><div className="es-k">已定版</div><div className="es-v">{shotsAll.filter(({ shot: x }) => x.status === "locked").length + project.assets.filter((a) => a.status === "locked").length}</div></div>
                                <div className="es-spec"><div className="es-k">已送剪辑</div><div className="es-v">{shotsAll.filter(({ shot: x }) => x.sentToEdit).length}</div></div>
                            </div>
                            <p className="es-note">点看板卡片跳到对应镜或资产，右栏详情随之切换。定版只有你能拍，AI 产物只进待审。</p>
                        </>
                    )
                    : tab === "script" ? (ep && scene ? (
                        <>
                            <h3>{scene.no} {scene.title} <span className={badgeCls(scene.status)}>{STATUS_LABEL[scene.status]}</span></h3>
                            <p className="es-sub2">第 {ep.no} 集《{ep.title}》· 本场 {scene.shots.length} 镜</p>
                            <div className="es-rsec">本场任务</div>
                            <div className="es-prompt">{scene.script.trim()
                                ? scene.script.trim().slice(0, 220) + (scene.script.trim().length > 220 ? "……" : "")
                                : "本场剧本还没写。在中栏写正文，或在对话栏让 Cooper 按大纲起草（先进待审）。"}</div>
                            <div className="es-rsec">出场资产（本场镜引用）</div>
                            <div className="es-chips" style={{ marginTop: 0 }}>
                                {[...new Set(scene.shots.flatMap((x) => x.assetRefs))].map((id) => {
                                    const a = assetById(project, id);
                                    return <span key={id} className={`es-chip${!a || a.status !== "locked" ? " es-miss" : ""}`}>
                                        {a ? `${a.name}${a.status !== "locked" ? " · 未定版" : ""}` : "引用失效"}</span>;
                                })}
                                {scene.shots.every((x) => x.assetRefs.length === 0) && <span className="es-chip">本场镜还没引用资产</span>}
                            </div>
                            <p className="es-note">剧本改动只标下游镜需复核，不静默覆盖已定版分镜。改稿走对话栏，结果先进待审对照。</p>
                        </>
                    ) : <div className="es-empty">选一集一场看本场任务。</div>)
                    : shot && scene && ep ? (
                        <>
                        <>
                            <h3>镜 {shot.no} <span className={badgeCls(shot.status)}>{STATUS_LABEL[shot.status]}</span>
                                {shot.needsReview && <span className="es-badge es-warn">需复核</span>}</h3>
                            <p className="es-sub2">{scene.no} {scene.title} · 台词估时 {(shot.dialogue.replace(/[^一-鿿]/g, "").length / 4.5).toFixed(1)} 秒（4.5 字/秒）</p>
                            <div className="es-export-bar">
                                <span>导出备份（次要）</span>
                                <select value={packScope} aria-label="导出范围" onChange={(e) => setPackScope(e.target.value as PackScope)}>
                                    <option value="shot">单镜</option><option value="scene">整场</option><option value="episode">整集</option>
                                </select>
                                <button onClick={() => setPackModal(packScope)}>预览导出包</button>
                                <button onClick={() => void exportPack("md")}><Download size={13} />MD</button>
                                <button onClick={() => void exportPack("json")}><Download size={13} />JSON</button>
                                <button className="es-primary" onClick={() => { setClosedSec((c) => ({ ...c, "shot-cands": false }));
                                    document.getElementById("es-cands")?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>回填登记生成结果</button>
                            </div>
                            {secHead("shot-basic", "基本信息 · 剧本片段 / 动作台词")}
                            {!closedSec["shot-basic"] && <div className="es-fields">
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
                            </div>}

                            {secHead("shot-refs", "引用资产（改资产自动标需复核）")}
                            {!closedSec["shot-refs"] && <>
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

                            </>}
                            {secHead("shot-prompts", "提示词（版本只增不改，作废保留）")}
                            {!closedSec["shot-prompts"] && <>
                            <div className="es-row" style={{ marginBottom: 8 }}>
                                {PROMPT_KINDS.map(({ kind, label }) => (
                                    <button key={kind} disabled={!latestPrompt(shot, kind)}
                                        onClick={() => void copyShotPrompt(shot, kind)}>复制{label}</button>))}
                            </div>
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
                                        {v.status === "draft" && <button onClick={() => { setPromptStatus(v.id, "review"); setNotice(`提示词 v${v.version} 已标待你批准`); }}>标待我批准</button>}
                                        {v.status === "review" && <button onClick={() => { setPromptStatus(v.id, "draft"); setNotice(`提示词 v${v.version} 已撤回待批准，回到草稿`); }}>撤回待批准</button>}
                                        {v.status === "review" && <button onClick={() => setPromptStatus(v.id, "locked")}>定版</button>}
                                        {v.status !== "void" && <button onClick={() => setPromptStatus(v.id, "void")}>作废</button>}
                                        <button className="es-del-btn" aria-label={`删除提示词 v${v.version}`}
                                            title="删除这个版本"
                                            onClick={() => deletePromptVersion(v.id)}><Trash2 size={12} /></button>
                                    </span>
                                </div>
                            ))}
                            <textarea rows={3} value={promptDraft} placeholder="写新版本提示词…（存为新版本，不覆盖旧版）"
                                onChange={(e) => setPromptDraft(e.target.value)} style={{ marginTop: 8 }} />
                            <div className="es-row" style={{ marginTop: 6 }}>
                                <button onClick={savePromptVersion} disabled={!promptDraft.trim()}>存为新版本</button>
                                <button onClick={() => void exportPack("copy")}><Copy size={13} />复制本镜包</button>
                            </div>

                            </>}
                            <div id="es-cands">{secHead("shot-cands", "生成结果回填登记（外部平台生成后登记候选，★ 为入选）")}</div>
                            {!closedSec["shot-cands"] && <>
                            <div className="es-cand-grid">
                            {shot.candidates.map((c) => (
                                <article key={c.id} className={`es-cand-card${c.selected ? " es-sel" : ""}`}>
                                    <div className="es-cand-thumb">{c.selected ? "已入选" : "候选"}</div>
                                    <b>{c.label}</b>
                                    <span>{c.platform ?? "手动登记"} · {new Date(c.createdAt).toLocaleString()}</span>
                                    {c.note && <span>{c.note}</span>}
                                    {c.link && <span className="es-cand-link">{c.link}</span>}
                                    <div className="es-row">
                                        {c.selected
                                            ? <button onClick={() => patchShot({ candidates: shot.candidates.map((x) => ({ ...x, selected: false })) })}>取消入选</button>
                                            : <button onClick={() => { patchShot({ candidates: shot.candidates.map((x) => ({ ...x, selected: x.id === c.id })) });
                                                setNotice(`镜 ${shot.no} 入选候选：${c.label}`); }}>标入选</button>}
                                    </div>
                                </article>
                            ))}
                            {shot.candidates.length === 0 && <p className="es-note">还没有候选。导出提示词包去即梦/可灵生成后，在下面登记。</p>}
                            </div>
                            <div className="es-cand-form">
                                <b>登记新候选</b>
                                <label>生成平台<select value={candPlatform} onChange={(e) => setCandPlatform(e.target.value)}>
                                    <option>即梦</option><option>可灵</option><option>其他</option></select></label>
                                <label>候选名<input value={candLabel} placeholder="如 候选 A / 首帧 2" onChange={(e) => setCandLabel(e.target.value)} /></label>
                                <label>文件或链接<input value={candLink} placeholder="粘贴链接或文件名" onChange={(e) => setCandLink(e.target.value)} /></label>
                                <label>备注（脸/动作/声音）<textarea rows={2} value={candNote} placeholder="例：脸稳，敲击三下节奏对" onChange={(e) => setCandNote(e.target.value)} /></label>
                                <label className="es-check"><input type="checkbox" checked={candSelectNow} onChange={(e) => setCandSelectNow(e.target.checked)} />登记后直接标为入选</label>
                                <button className="es-primary" disabled={!candLabel.trim()} onClick={() => {
                                    const sel = candSelectNow || shot.candidates.length === 0;
                                    patchShot({ candidates: [...shot.candidates.map((x) => sel ? { ...x, selected: false } : x),
                                        { id: uid(), label: candLabel.trim(), platform: candPlatform, link: candLink.trim() || undefined,
                                          note: candNote.trim() || undefined, selected: sel, createdAt: now() }] });
                                    setCandLabel(""); setCandLink(""); setCandNote(""); setCandSelectNow(false);
                                    setNotice(`镜 ${shot.no} 已登记候选${sel ? "并标入选" : ""}`);
                                }}>登记候选</button>
                                <span className="es-note">候选只登记不覆盖正本；定版仍由你拍。</span>
                            </div>
                            <div className="es-row" style={{ marginTop: 8 }}>
                                <span className="es-note">{shot.candidates.some((c) => c.selected) ? "已入选，可送剪辑" : "标入选后可送剪辑"}</span>
                                <button className="es-primary" disabled={!shot.candidates.some((c) => c.selected) && !shot.sentToEdit}
                                    onClick={() => { patchShot({ sentToEdit: !shot.sentToEdit }, `镜 ${shot.no} ${shot.sentToEdit ? "撤回送剪" : "送剪辑工作室"}`);
                                        setNotice(shot.sentToEdit ? `镜 ${shot.no} 已撤回送剪` : `镜 ${shot.no} 已标记送剪辑工作室（带镜号/时长/入选候选）`); }}>
                                    {shot.sentToEdit ? "撤回送剪" : "送剪辑工作室"}</button>
                            </div>
                            </>}
                        </>
                        <>
                            <div className="es-actions">
                                {shot.status === "review"
                                    ? <button onClick={() => { patchShot({ status: "draft" }, `镜 ${shot.no} 撤回待批准`); setNotice(`镜 ${shot.no} 已撤回待批准，回到草稿`); }}><Undo2 size={13} />撤回待批准</button>
                                    : <button onClick={() => { patchShot({ status: "review" }, `镜 ${shot.no} 标待我批准`); setNotice(`镜 ${shot.no} 已标待你批准`); }}>本镜标待我批准</button>}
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
                                    setShotId(scene.shots.find((x) => x.id !== shot.id)?.id?? null);
                                }}><Trash2 size={13} />删除本镜</button>
                            </div>
                            <p className="es-note">定版后下游才能引用；上游改动只标「需复核」，不静默覆盖。任何 AI 都不能定版，定版只有你。</p>
                        </>
                        </>
                    ) : <div className="es-empty">选一镜看详情。还没有镜就先在分镜页加镜，或载入示例。</div>}
                </div>}
                {rightTab === "chat" && <div className="es-chatbox">
                    <div className="es-chat-head">
                        <div className="es-sess-row">
                            <div className="es-sess-wrap"
                                onKeyDown={(e) => { if (e.key === "Escape") setSessMenuOpen(false); }}>
                                <button className="es-sess-cur" aria-haspopup="listbox"
                                    aria-expanded={sessMenuOpen}
                                    title="切换历史会话（按当前剧 × 当前对话对象隔离）"
                                    onClick={() => { setSessMenuOpen((o) => !o); setConfirmDeleteId(null); }}>
                                    <span className="es-sess-cur-title">{curSession?.title ?? "新对话"}</span>
                                    <ChevronDown size={14} className={`es-chev${sessMenuOpen ? " es-open" : ""}`} />
                                </button>
                                {sessMenuOpen && <>
                                    <button className="es-menu-backdrop" aria-label="关闭会话列表"
                                        onClick={() => setSessMenuOpen(false)} />
                                    <div className="es-sess-menu" role="listbox" aria-label="历史会话">
                                        <div className="es-sess-menu-head">《{project.name}》· 与 {chatTarget.name} 的会话</div>
                                        {scopeSessions.length === 0 &&
                                            <p className="es-sess-empty">还没有会话，点右上「新对话」开始。</p>}
                                        {scopeSessions.map((s) => (
                                            <div key={s.id} role="option" aria-selected={curSession?.id === s.id}
                                                className={`es-sess-item${curSession?.id === s.id ? " es-on" : ""}`}>
                                                {renameId === s.id ? (
                                                    <input className="es-sess-rename" value={renameText} autoFocus
                                                        aria-label="会话名"
                                                        onChange={(e) => setRenameText(e.target.value)}
                                                        onKeyDown={(e) => {
                                                            if (e.key === "Enter") renameSession(s.id);
                                                            if (e.key === "Escape") setRenameId(null);
                                                        }}
                                                        onBlur={() => renameSession(s.id)} />
                                                ) : confirmDeleteId === s.id ? (
                                                    <span className="es-sess-confirm">删除这个会话？
                                                        <button className="es-danger" onClick={() => deleteSession(s.id)}>确认删除</button>
                                                        <button onClick={() => setConfirmDeleteId(null)}>取消</button>
                                                    </span>
                                                ) : (<>
                                                    <button className="es-sess-main" onClick={() => pickSession(s.id)}>
                                                        <span className="es-sess-title">{s.title}</span>
                                                        {sessionUnread(s) && <span className="es-unread es-sess-dot" aria-label="有新回复" />}
                                                        <span className="es-sess-time">{s.messages.length} 条 · {relTime(s.updatedAt)}</span>
                                                    </button>
                                                    <button className="es-sess-act" aria-label={`重命名会话 ${s.title}`}
                                                        title="重命名"
                                                        onClick={() => { setRenameId(s.id); setRenameText(s.title); }}>
                                                        <Pencil size={13} /></button>
                                                    <button className="es-sess-act" aria-label={`删除会话 ${s.title}`}
                                                        title="删除会话"
                                                        onClick={() => setConfirmDeleteId(s.id)}>
                                                        <Trash2 size={13} /></button>
                                                </>)}
                                            </div>
                                        ))}
                                    </div>
                                </>}
                            </div>
                            <button className="es-sess-new" onClick={newSession}
                                title="新建一个空会话，历史会话保留在左侧下拉里">
                                <SquarePen size={14} />新对话</button>
                        </div>
                        <div className="es-chat-title">对话对象
                            <div className="es-who-tabs">
                                {enabledContacts.map((c) => (
                                    <button key={c.id} className={chatTarget.id === c.id ? "es-on" : ""}
                                        title={`${c.role || c.name} · ${PERMISSION_LABEL[c.permission]} · ${online[c.id] ? "已连接" : "未连接"}`}
                                        onClick={() => selectContact(c.id)}>
                                        <span className={`es-dot${online[c.id] ? "" : " es-off"}`} />{c.name}
                                        {contactUnread(c) && <span className="es-unread" aria-label="有新回复" />}</button>
                                ))}
                            </div>
                        </div>
                        <div className="es-conn-line"><span className={`es-dot${chatOnline ? "" : " es-off"}`} />
                            {chatTarget.name} {chatOnline === null ? "连接中…" : chatOnline ? "已连接" : "未连接"}
                            {chatTarget.role ? ` · ${chatTarget.role}` : ""} · 权限：{PERMISSION_LABEL[chatTarget.permission]}
                            {chatTarget.permission === "read" && "（回复只展示）"}</div>
                    </div>
                    {chatOnline === false && (
                        <p className="es-offline">{chatTarget.builtin
                            ? "队列服务没在跑，对话栏离线。队列随 Everboard 本地服务自动带起，重启 Everboard 后再回来发话；仍离线就看服务日志里「EverScript 对话队列」几行。管理功能不受影响。"
                            : `${chatTarget.name} 未连接：对方队列没开通、没在跑，或不在同一 Tailscale 私有网。把开通指引发给对方，对方队列起来后这里会自动变已连接。`}</p>
                    )}
                    <div className="es-chat-log-wrap">
                    <div className="es-chat-log" ref={chatLogRef} onScroll={onChatScroll}>
                        {(chat.length === 0 || showStarters) && <div className="es-starters">
                            <h3>和 {chatTarget.name} 聊聊创作想法
                                {chat.length > 0 && <button className="es-starters-close" aria-label="收起起点卡"
                                    onClick={() => setShowStarters(false)}><X size={13} /></button>}</h3>
                            <p>自动带当前集 / 场 / 镜上下文 · 产物只进待审，定版由你拍</p>
                            {STARTERS.map((st) => (
                                <button key={st.title} className="es-starter" onClick={() => void sendChat(st.prompt)}>
                                    <span><b>{st.title}</b><small>{st.sub}</small></span><ChevronRight size={15} />
                                </button>
                            ))}
                        </div>}
                        {chat.map((m, i, arr) => {
                            const prev = arr[i - 1];
                            const showCtx = m.role === "user" && m.context &&
                                !(prev?.role === "user" && prev.context === m.context);
                            const showName = m.role !== "user" && prev?.role === "user";
                            const parsed = m.role !== "user" ? parseActions(m.text) : null;
                            const userSplit = m.role === "user" ? splitUserText(m) : null;
                            const display = parsed?.cleanText ?? userSplit?.main
                                ?? m.text.split("\n\n【写回协议】")[0];
                            const ctxExpanded = !!expandedMsgs[`${m.id}:ctx`];
                            const longMsg = display.length > 600 || display.split("\n").length > 12;
                            const expanded = !!expandedMsgs[m.id];
                            const shown = longMsg && !expanded
                                ? `${display.split("\n").slice(0, 10).join("\n").slice(0, 500)}…` : display;
                            return (
                                <div key={m.id} className={`es-msg-row${m.role === "user" ? " es-me" : ""}`}>
                                    {showCtx && <div className="es-ctx">{m.context}</div>}
                                    {showName && <div className="es-who2">{chatTarget.name}</div>}
                                    <div className="es-msg">{shown}
                                        {longMsg && <button className="es-msg-fold" aria-expanded={expanded}
                                            onClick={() => setExpandedMsgs((prev) =>
                                                ({ ...prev, [m.id]: !prev[m.id] }))}>
                                            {expanded ? "收起" : "展开全文"}</button>}
                                    </div>
                                    {userSplit?.attached && (
                                        <div className="es-attached">
                                            <button className="es-attached-btn" aria-expanded={ctxExpanded}
                                                onClick={() => setExpandedMsgs((prev) =>
                                                    ({ ...prev, [`${m.id}:ctx`]: !prev[`${m.id}:ctx`] }))}>
                                                已带上下文{userSplit.label ? `：${userSplit.label}` : ""} · {ctxExpanded ? "收起" : "展开"}</button>
                                            {ctxExpanded && <div className="es-attached-body">{userSplit.attached}</div>}
                                        </div>
                                    )}
                                    {parsed && parsed.actions.length > 0 && (
                                        <button className="es-action-note" onClick={() => setTab("board")}>
                                            已进制片看板「待我审」：{parsed.actions.map((a) => ACTION_LABEL[a.type]).join("、")}
                                            ，点卡批准或驳回</button>
                                    )}
                                    {parsed && parsed.errors.length > 0 && (
                                        <div className="es-action-err">
                                            结构化产物解析失败（{parsed.errors.join("；")}），消息原文保留，未落待审卡</div>
                                    )}
                                </div>
                            );
                        })}
                        {awaiting && (
                            <div className="es-msg-row">
                                <div className="es-who2">{chatTarget.name}</div>
                                <div className="es-msg es-typing">{awaitingLong
                                    ? `回复有点慢，可能 ${chatTarget.name} 那边正忙或通道断了；消息还在队列里，连上会自动回。`
                                    : `${chatTarget.name} 正在回复…`}</div>
                            </div>
                        )}
                    </div>
                    {hasNewBelow && <button className="es-back-bottom" onClick={scrollChatBottom}>
                        <ArrowDown size={13} />有新回复 · 回到底部</button>}
                    </div>
                    {toolPanel === "skills" && <div className="es-toolpanel" role="dialog" aria-label="技能货架">
                        <div className="es-tp-head"><b>技能货架</b>
                            <span className="es-tp-search"><Search size={13} />
                                <input value={skillQuery} placeholder="搜索技能" aria-label="搜索技能"
                                    onChange={(e) => setSkillQuery(e.target.value)} /></span>
                            <button onClick={() => setToolPanel(null)} aria-label="关闭技能货架"><X size={14} /></button></div>
                        <div className="es-tp-cats">
                            {["全部", ...SKILL_GROUPS.map((g) => g.cat)].map((c) => (
                                <button key={c} className={skillCat === c ? "es-on" : ""} onClick={() => setSkillCat(c)}>{c}</button>
                            ))}
                        </div>
                        <div className="es-tp-list">
                            {SKILL_GROUPS.filter((g) => skillCat === "全部" || g.cat === skillCat).map((g) => (
                                <div key={g.cat}><div className="es-tp-cat">{g.cat}{g.note && <span> · {g.note}</span>}</div>
                                    {g.items.filter((it) => !skillQuery || `${it.name}${it.desc}${it.id}`.includes(skillQuery)).map((it) => (
                                        <button key={it.id} className={`es-tp-item${selSkill?.id === it.id ? " es-on" : ""}`}
                                            aria-pressed={selSkill?.id === it.id}
                                            onClick={() => { setSelSkill({ ...it, cat: g.cat }); setToolPanel(null); }}>
                                            <span className="es-tp-main"><b>{it.name}</b><small>{it.desc}</small></span>
                                            {selSkill?.id === it.id && <Check size={15} className="es-tp-check" />}</button>
                                    ))}</div>
                            ))}
                        </div>
                    </div>}
                    {toolPanel === "models" && <div className="es-toolpanel" role="dialog" aria-label="模型面板">
                        <div className="es-tp-head"><b>模型</b><span className="es-tp-note">走宿主渠道配置，设置里管 Key</span>
                            <button onClick={() => setToolPanel(null)} aria-label="关闭模型面板"><X size={14} /></button></div>
                        <div className="es-tp-cats">
                            {MODEL_CAPS.map(({ cap, label }) => (
                                <button key={cap} className={modelCap === cap ? "es-on" : ""}
                                    onClick={() => void openModels(cap)}>{label}</button>
                            ))}
                        </div>
                        {modelList === null ? <p className="es-empty">正在读取宿主渠道模型…</p>
                        : modelList.length === 0 ? <p className="es-empty">{modelErr || "这类模型还没配置，去设置 → 渠道填 Key 并拉取模型列表。"}</p>
                        : <div className="es-tp-list">{modelList.map((m) => (
                            <button key={m.value} className={`es-tp-item${modelSel[modelCap] === m.value ? " es-on" : ""}`}
                                aria-pressed={modelSel[modelCap] === m.value}
                                onClick={() => pickModel(m.value)}>
                                <span className="es-tp-main"><b>{m.label}</b><small>{modelSel[modelCap] === m.value ? "当前选用" : "点选为当前模型"}</small></span>
                                {modelSel[modelCap] === m.value && <Check size={15} className="es-tp-check" />}</button>
                        ))}</div>}
                        {(modelCap === "image" || modelCap === "video") && <div className="es-tp-params">
                            <span>画面比例</span>
                            {["9:16", "16:9", "1:1", "4:5", "21:9"].map((r) => (
                                <button key={r} className={modelRatio === r ? "es-on" : ""} onClick={() => setModelRatio(r)}>{r}</button>
                            ))}
                            {modelCap === "video" && <><span>时长</span>
                                {["4", "5", "10", "15"].map((d) => (
                                    <button key={d} className={modelDur === d ? "es-on" : ""} onClick={() => setModelDur(d)}>{d}秒</button>
                                ))}</>}
                            <small>参数随下一次生成任务带上（画布生成节点同口径）</small>
                        </div>}
                        {modelCap === "text" && <button className="es-primary es-gen" disabled={!chatInput.trim() || generating}
                            onClick={() => void generateWithModel()}>
                            {generating ? "生成中…" : "用所选文本模型出稿 → 待审对照"}</button>}
                    </div>}
                    <div className="es-chat-in">
                        {atOpen && atOptions.length > 0 && (
                            <div className="es-at-menu" role="listbox" aria-label="@ 选择器">
                                {atOptions.slice(0, 30).map((o, i) => (
                                    <button key={`${o.mention.type}-${o.mention.id}`} role="option"
                                        aria-selected={i === atIndex}
                                        className={`es-at-item${i === atIndex ? " es-on" : ""}`}
                                        onMouseEnter={() => setAtIndex(i)}
                                        onClick={() => pickMention(o)}>
                                        <span className="es-at-group">{o.group}</span>
                                        <span className="es-at-main"><b>{o.mention.label}</b><small>{o.sub}</small></span>
                                    </button>
                                ))}
                                <div className="es-at-foot">上下选 · 回车确认 · Esc 关闭 · 可多选</div>
                            </div>
                        )}
                        {(multiSel.length > 0 || selSkill || modelSel.text) && <span className="es-ctx-chip">
                            {multiSel.length > 0 && <>已选顺序：{multiSel.map((m) => m.label).join(" → ")}
                                <button className="es-chip-x" aria-label="清空多选"
                                    onClick={() => setMultiSel([])}><X size={11} /></button></>}
                            {selSkill && <>{multiSel.length > 0 ? " · " : ""}技能：{selSkill.name}
                                <button className="es-chip-x" aria-label="取消技能" onClick={() => setSelSkill(null)}><X size={11} /></button></>}
                            {modelSel.text && <>{multiSel.length > 0 || selSkill ? " · " : ""}文本模型已选</>}</span>}
                        {mentions.length > 0 && <span className="es-mentions">
                            {mentions.map((m) => (
                                <span key={`${m.type}-${m.id}`} className="es-mention-chip">{m.label}
                                    <button className="es-chip-x" aria-label={`取消 ${m.label}`}
                                        onClick={() => setMentions((prev) =>
                                            prev.filter((x) => !(x.type === m.type && x.id === m.id)))}>
                                        <X size={11} /></button>
                                </span>
                            ))}
                        </span>}
                        <div className="es-chat-tools">
                            <button className={showStarters ? "es-on" : ""}
                                onClick={() => setShowStarters((v) => !v)}>起点卡</button>
                            <button className={toolPanel === "skills" ? "es-on" : ""}
                                onClick={() => setToolPanel(toolPanel === "skills" ? null : "skills")}>
                                <Sparkles size={13} />技能</button>
                            <button className={toolPanel === "models" ? "es-on" : ""}
                                onClick={() => toolPanel === "models" ? setToolPanel(null) : void openModels(modelCap)}>
                                <Cpu size={13} />模型</button>
                        </div>
                        <div className="es-input-row">
                            <textarea value={chatInput} rows={2} aria-label={`跟 ${chatTarget.name} 说`}
                                placeholder={`跟 ${chatTarget.name} 说…（自动带当前上下文 · @ 选审稿/技能/引用 · / 技能 · Enter 发送 Shift+Enter 换行）`}
                                onChange={(e) => onChatInputChange(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing) return;
                                    if (atOpen && atOptions.length) {
                                        if (e.key === "ArrowDown") { e.preventDefault();
                                            setAtIndex((i) => Math.min(i + 1, Math.min(atOptions.length, 30) - 1)); return; }
                                        if (e.key === "ArrowUp") { e.preventDefault();
                                            setAtIndex((i) => Math.max(i - 1, 0)); return; }
                                        if (e.key === "Enter") { e.preventDefault();
                                            pickMention(atOptions[Math.min(atIndex, atOptions.length - 1)]); return; }
                                        if (e.key === "Escape") { e.preventDefault(); setAtOpen(false); return; }
                                    }
                                    if (e.key === "/" && !chatInput.trim()) {
                                        e.preventDefault(); setToolPanel("skills"); return;
                                    }
                                    if (e.key === "Escape") { setToolPanel(null); return; }
                                    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendChat(); }
                                }} />
                            <button className="es-primary es-send" onClick={() => void sendChat()} disabled={!chatInput.trim()}>
                                <Send size={13} />发送</button>
                        </div>
                    </div>
                </div>}
                </>}
            </aside>
            </div>
            {packModal && shot && scene && ep && (() => {
                const pack = buildPromptPack(project, ep, scene, shot, packModal, { includeLock: packLock, includeAssets: packAssets });
                const copyText = async (text: string, what: string) => {
                    try { await navigator.clipboard.writeText(text); setNotice(`已复制${what}`); }
                    catch { setNotice("复制失败，浏览器没给剪贴板权限"); } };
                return (
                <div className="es-keys-backdrop" onClick={() => setPackModal(null)}>
                    <div className="es-keys es-pack-modal" role="dialog" aria-label="导出提示词包预览" onClick={(e) => e.stopPropagation()}>
                        <h3>导出提示词包 · {packModal === "shot" ? `镜 ${shot.no}` : packModal === "scene" ? `整场 ${scene.no}` : `整集 第 ${ep.no} 集`}</h3>
                        <p className="es-note">{scene.no} {scene.title} · 共 {pack.shotCount} 镜。包内含锁定块与引用资产，生成时一并带上。</p>
                        <div className="es-row">
                            {([["shot", "单镜"], ["scene", `整场 ${scene.shots.length} 镜`], ["episode", `整集 ${ep.scenes.reduce((n, x) => n + x.shots.length, 0)} 镜`]] as [PackScope, string][]).map(([sc, label]) => (
                                <button key={sc} className={packModal === sc ? "es-primary" : ""} aria-pressed={packModal === sc}
                                    onClick={() => { setPackModal(sc); setPackScope(sc); }}>{label}</button>))}
                            <span style={{ flex: 1 }} />
                            {(["md", "json"] as const).map((f) => (
                                <button key={f} className={packFormat === f ? "es-primary" : ""} aria-pressed={packFormat === f}
                                    onClick={() => setPackFormat(f)}>{f === "md" ? "Markdown" : "JSON"}</button>))}
                        </div>
                        <div className="es-pack-body">
                        {pack.shots.map((sh) => (
                            <section key={`${sh.sceneNo}-${sh.shotNo}`} className="es-pack-shot">
                                <b>{sh.sceneNo} · 镜 {sh.shotNo}</b>
                                {PROMPT_KINDS.map(({ kind, label }) => {
                                    const v = (sh.prompts as Record<string, { version: number | null; status: string; text: string }>)[kind];
                                    return <div key={kind} className="es-pack-sec">
                                        <div className="es-row"><span>{label}提示词{v.version ? ` v${v.version}（${v.status}）` : "（未写）"}</span>
                                            <span style={{ flex: 1 }} />
                                            <button disabled={!v.text} onClick={() => void copyText(v.text, `${label}提示词`)}>复制本段</button></div>
                                        <p>{v.text || "（未写）"}</p>
                                    </div>;
                                })}
                                {packAssets && <>
                                <p className="es-note">引用资产清单（生成时上传对应正本图）</p>
                                <div className="es-pack-assets">
                                    {sh.assets.length === 0 && <span className="es-chip">无引用资产</span>}
                                    {sh.assets.map((a) => <div key={a.name} className="es-pack-asset">
                                        <b>{a.name}</b><span>{a.kind}正本 · {a.status}{a.storageKey ? ` · ${a.storageKey}` : ""}</span>
                                        {packLock && a.lockBlock && <span>锁定块：{a.lockBlock}</span>}
                                    </div>)}
                                </div></>}
                            </section>))}
                        </div>
                        <div className="es-row">
                            <label className="es-check"><input type="checkbox" checked={packLock} onChange={(e) => setPackLock(e.target.checked)} />含锁定块</label>
                            <label className="es-check"><input type="checkbox" checked={packAssets} onChange={(e) => setPackAssets(e.target.checked)} />含资产清单</label>
                            <span style={{ flex: 1 }} />
                            <button onClick={() => setPackModal(null)}>取消</button>
                            <button onClick={() => void exportPack(packFormat, packModal)}>下载 .{packFormat === "md" ? "md" : "json"}</button>
                            <button className="es-primary" onClick={() => void copyText(packFormat === "md" ? pack.md : pack.json, "整包")}>复制整包</button>
                        </div>
                    </div>
                </div>);
            })()}
            {confirmDelete && (
                <div className="es-keys-backdrop" onClick={() => setConfirmDelete(null)}>
                    <div className="es-keys es-confirm" role="alertdialog" aria-label={confirmDelete.title}
                        onClick={(e) => e.stopPropagation()}>
                        <div className="es-keys-head"><b>{confirmDelete.title}</b>
                            <button aria-label="取消删除" onClick={() => setConfirmDelete(null)}>
                                <X size={14} /></button></div>
                        <p className="es-confirm-body">{confirmDelete.body}</p>
                        {confirmDelete.locked && (
                            <label className="es-confirm-locked">
                                <input type="checkbox" checked={confirmLockedOk}
                                    onChange={(e) => setConfirmLockedOk(e.target.checked)} />
                                这是已定版内容，我确认删除
                            </label>
                        )}
                        <div className="es-row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
                            <button onClick={() => setConfirmDelete(null)}>取消</button>
                            <button className="es-danger-solid"
                                disabled={confirmDelete.locked && !confirmLockedOk}
                                onClick={() => { const run = confirmDelete.run;
                                    setConfirmDelete(null); run(); }}>
                                <Trash2 size={13} />{confirmDelete.locked ? "确认删除已定版项" : "确认删除"}</button>
                        </div>
                    </div>
                </div>
            )}
            {showKeys && (
                <div className="es-keys-backdrop" onClick={() => setShowKeys(false)}>
                    <div className="es-keys" role="dialog" aria-label="快捷键说明"
                        onClick={(e) => e.stopPropagation()}>
                        <div className="es-keys-head"><b>快捷键</b>
                            <button aria-label="关闭快捷键说明" onClick={() => setShowKeys(false)}>
                                <X size={14} /></button></div>
                        {[
                            ["@（输入框内）", "打开选择器：审稿对象 / 技能 / 资产 / 场 / 镜，可多选，上下选回车确认"],
                            ["/（输入框为空或非输入时）", "打开技能货架"],
                            ["Enter", "发送消息"],
                            ["Shift + Enter", "换行"],
                            ["Ctrl + Enter", "发送消息"],
                            ["Ctrl + K", "新对话"],
                            ["Alt + 1 / 2 / 3 / 4", "切剧本 / 分镜 / 资产 / 制片看板"],
                            ["? 或 Ctrl + /", "打开 / 关闭本说明"],
                            ["Esc", "关闭弹窗 / 选择器 / 菜单"],
                        ].map(([k, v]) => (
                            <div className="es-keys-row" key={k}><kbd>{k}</kbd><span>{v}</span></div>
                        ))}
                    </div>
                </div>
            )}
            {notice && <div className="es-notice">{notice}</div>}
        </div>
    );
}

export const scriptDeskPage: PluginPage = {
    id: "everscript:desk",
    title: "剧本创作",
    icon: <BookOpenText size={16} />,
    navigation: true,
    immersiveWhen: "project",
    Content: ScriptDesk,
};
