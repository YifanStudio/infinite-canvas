// EverScript 剧本台页面：集/场/镜管理、审阅门与定版锁、资产引用、看板、
// 右侧对话栏直连本机队列服务（127.0.0.1:18741，Cooper hook 轮询回复）。
import { useCallback, useEffect, useMemo, useRef, useState} from "react";
import { ArrowLeft, BookOpenText, Home, Menu, Check, ChevronRight, Copy, Cpu, Download, Lock, MessageSquare, PanelRightClose, PanelRightOpen, Plus, Search, Send, Sparkles, Trash2, Undo2, Upload, X} from "lucide-react";
import type { PluginPage, PluginPageProps} from "@infinite-canvas/plugin-sdk";
import {
ASSET_KIND_LABEL, PROMPT_KINDS, STATUS_LABEL, allShots, assetById, createProject, exportMarkdown,
importMarkdown, latestPrompt, logHistory, newEpisode, newScene, newShot, now, refCount,
sampleProject, uid, unfinalizedRefs, validateProject,
type Asset, type AssetKind, type PromptKind, type ScriptProject, type Shot, type Status,
} from "../core/model";
import { COOPER, PERMISSION_LABEL, contactsSignature, loadContacts, type Contact } from "../core/contacts";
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
interface ChatMsg { id: string; role: string; text: string; context?: string; ts: number; handled?: boolean}
const EMPTY_CHAT: ChatMsg[] = [];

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
const [threads, setThreads] = useState<Record<string, ChatMsg[]>>({});
const [online, setOnline] = useState<Record<string, boolean | null>>({});
const chat = threads[chatTarget.id]?? EMPTY_CHAT;
const chatOnline = online[chatTarget.id]?? null;
const [chatInput, setChatInput] = useState("");
const [toolPanel, setToolPanel] = useState<null | "skills" | "models">(null);
const [showStarters, setShowStarters] = useState(false);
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
const [rightTab, setRightTab] = useState<"detail" | "chat">(() => {
try { return localStorage.getItem("everscript:right-tab") === "chat"? "chat": "detail";} catch { return "detail";}
});
const [seenChat, setSeenChat] = useState<Record<string, number>>({});
const switchRightTab = (t: "detail" | "chat") => {
setRightTab(t);
try { localStorage.setItem("everscript:right-tab", t);} catch { /* 偏好不可写只影响下次 */ }
};
useEffect(() => {
if (rightTab === "chat") setSeenChat((prev) => ({...prev, [chatTarget.id]: chat.length}));
}, [chat, rightTab, chatTarget.id]);
const contactUnread = (c: Contact) => {
const msgs = threads[c.id]?? [];
return msgs.length > (seenChat[c.id]?? 0) && msgs[msgs.length - 1]?.role !== "user"
&& !(rightTab === "chat" && c.id === chatTarget.id);
};
const chatUnread = contacts.some(contactUnread);
const [rightCollapsed, setRightCollapsed] = useState(() => {
try { return localStorage.getItem("everscript:right-collapsed") === "1";} catch { return false;}
});
const toggleRight = () => setRightCollapsed((v) => {
try { localStorage.setItem("everscript:right-collapsed", v ? "0" : "1");} catch { /* 同上 */ }
return !v;
});
const [rightWidth, setRightWidth] = useState(() => {
try { const v = Number(localStorage.getItem("everscript:right-width")); return v >= 320 && v <= 560? v: 384;}
catch { return 384;}
});
const dragRightEdge = (e: React.PointerEvent) => {
e.preventDefault();
const box = rightRef.current?.getBoundingClientRect(); if (!box) return;
const maxW = Math.min(560, window.innerWidth * 0.4);
const move = (ev: PointerEvent) => {
const w = Math.round(Math.min(maxW, Math.max(320, box.right - ev.clientX)));
setRightWidth(w);
try { localStorage.setItem("everscript:right-width", String(w));} catch { /* 偏好不可写只影响下次 */ }
};
const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);};
window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
};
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
const lib = await ctx.storage.get<{ projects: unknown[]; archived?: Record<string, boolean> }>(LIBRARY_KEY).catch(() => null);
if (cancelled) return;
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

// ---- 对话栏：每个联系人一条独立队列线程，轮询 /thread 探测连接并取回复 ----
// 上下文最小化：只带当前集/场/镜标签与 Liu 主动发送/送审的文本，不发全工程。
const contactsRef = useRef(contacts); contactsRef.current = contacts;
const refreshChat = useCallback(async () => {
await Promise.all(contactsRef.current.map(async (c) => {
try {
const r = await fetch(`http://${c.host}/thread`, { signal: AbortSignal.timeout(3000)});
if (!r.ok) throw new Error(String(r.status));
const msgs = await r.json() as ChatMsg[];
setThreads((prev) => ({...prev, [c.id]: msgs}));
setOnline((prev) => ({...prev, [c.id]: true}));
} catch { setOnline((prev) => ({...prev, [c.id]: false}));}
}));
}, []);
useEffect(() => { const el = chatLogRef.current; if (el) el.scrollTop = el.scrollHeight; }, [chat, chatTarget.id]);
useEffect(() => {
void refreshChat();
const t = setInterval(() => void refreshChat(), 2500);
return () => clearInterval(t);
}, [refreshChat, contacts]);
const postQueue = async (contact: Contact, text: string, context: string) => {
const r = await fetch(`http://${contact.host}/send`, { method: "POST", headers: { "Content-Type": "application/json"},
body: JSON.stringify({ text, context}), signal: AbortSignal.timeout(5000)});
if (!r.ok) throw new Error(String(r.status));
};
const sendChat = async (override?: string) => {
const raw = (override ?? chatInput).trim(); if (!raw) return;
const reviewIntent = !!ep && /(审一下|审稿|送审|帮我审|看看这集|审这集)/.test(raw);
const reviewBody = reviewIntent && ep ? "\n\n【审稿】请审第 " + ep.no + " 集《" + ep.title + "》，当前停在 " + contextLabel + "。"
    + "按审稿标准给意见：每个人物在场理由、每个反应支点、机制一遍看懂、每场必要性、台词像人说话；"
    + "指出问题并给改法，改稿只作待审建议，不要替我定版。\n\n"
    + ep.scenes.map((sc) => ["【" + sc.no + " " + sc.title + "】", sc.script.trim() || "（本场剧本未写）",
        ...sc.shots.map((sh) => "镜 " + sh.no + "（" + sh.shotSize + " · " + sh.camera + " · " + sh.durationSec + " 秒 · " + STATUS_LABEL[sh.status] + "）动作：" + (sh.action || "未填") + (sh.dialogue ? " 台词：" + sh.dialogue : ""))].join("\n")).join("\n\n") : "";
const text = (selSkill
    ? `【技能：${selSkill.name}（${selSkill.cat}）】${selSkill.desc}。请按这个岗位/技能处理下面这件事${selSkill.cat === "导演" ? "（导演点名制：只用这一套）" : ""}，产物只作待审建议。\n${raw}`
    : raw) + reviewBody;
try {
await postQueue(chatTarget, text, contextLabel);
if (reviewIntent && ep) mutate((p) => { const e = p.episodes.find((x) => x.id === ep.id); if (e && e.status !== "locked") e.status = "review"; },
    `第 ${ep.no} 集对话送 ${chatTarget.name} 审`);
if (!override) setChatInput(""); setOnline((prev) => ({...prev, [chatTarget.id]: true})); void refreshChat();
setNotice(`已发送给 ${chatTarget.name}，回复会落进对话栏（约十几秒）`);
} catch {
setOnline((prev) => ({...prev, [chatTarget.id]: false}));
setNotice(`${chatTarget.name} 的队列离线，消息没发出去`);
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
const generateWithModel = async () => {
    const prompt = chatInput.trim();
    if (!prompt || generating) return;
    const model = modelSel.text;
    const label = modelList?.find((m) => m.value === model)?.label ?? model ?? "宿主文本模型";
    setGenerating(true);
    try {
        const { text } = await ctx.models.generateText({
            prompt: `当前上下文：${contextLabel}。项目《${project.name}》。\n${selSkill ? `按技能「${selSkill.name}（${selSkill.cat}）」处理。\n` : ""}${prompt}\n产物只作待审建议，不要声称已定版。`,
            model: model || undefined,
        });
        mutate((p) => { p.pendingDrafts.push({ id: uid(), author: label, createdAt: now(),
            context: contextLabel, text, state: "pending" }); }, `${label} 出稿转待审对照稿`);
        setChatInput(""); setToolPanel(null);
        setNotice(`已用 ${label} 出稿，进待审对照（署名模型名），在制片看板批准或驳回；定版仍由你拍`);
    } catch {
        setNotice("文本模型调用失败：多半是渠道未配置或 Key 无效，去设置 → 渠道检查。没有伪造结果。");
    } finally { setGenerating(false); }
};
// 送审改走对话：消息含审稿意图时自动附当前集全文并置待审（见 sendChat），顶栏无送审按钮。
// 权限落地：写待审/拆镜转写联系人的回复可一键转待审对照稿并署名；只读只展示。任何联系人不能定版。
const toPendingDraft = (m: ChatMsg) => {
mutate((p) => { p.pendingDrafts.push({ id: uid(), author: chatTarget.name, createdAt: now(),
context: contextLabel, text: m.text, state: "pending"}); }, `${chatTarget.name} 回复转待审对照稿`);
setNotice(`已转待审对照稿（署名 ${chatTarget.name}），在制片看板批准或驳回`);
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
                                    <button onClick={(e) => { e.stopPropagation();
                                        setArchived((prev) => ({ ...prev, [p.id]: !prev[p.id] })); }}>
                                        {archived[p.id] ? "取消归档" : "归档"}</button></div>
                            </div>
                        </article>); })}
                    <button className="es-ov-new" onClick={createScript}>
                        <Plus size={30} /><b>新建剧本</b><span>从点子、上传剧本或爆款拆解开始</span>
                    </button>
                </div>
                {!libList.length && <p className="es-empty">这个筛选下还没有剧本。</p>}
            </div>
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
                                <button role="menuitem" title="撤回本集送审，回到草稿（已发出的消息撤不回，意见回来也只作参考）"
                                    onClick={() => { setMenuOpen(false);
                                        mutate((p) => { const e = p.episodes.find((x) => x.id === ep.id); if (e) e.status = "draft"; },
                                            `第 ${ep.no} 集撤回送审`); setNotice(`第 ${ep.no} 集已撤回送审，回到草稿`); }}>
                                    <Undo2 size={14} />撤回送审</button>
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
                                <ChevronRight size={14} className={`es-chev${expanded ? " es-open" : ""}`} />
                                <span className="es-tt">第 {e.no} 集《{e.title}》
                                    <span className="es-meta">{project.arcs.find((a) => a.id === e.arcId)?.title ?? "未分篇"} · {e.scenes.reduce((n, s) => n + s.shots.length, 0)} 镜</span>
                                </span>
                                <span className={badgeCls(e.status)}>{STATUS_LABEL[e.status]}</span>
                            </div>
                            <div className={`es-scenes${expanded ? " es-open" : ""}`} aria-hidden={!expanded}>
                                <div className="es-scenes-in">
                                {e.scenes.map((s) => (
                                    <div key={s.id} className={`es-scene${ep?.id === e.id && scene?.id === s.id ? " es-active" : ""}`}
                                        title={`${s.no} ${s.title}`}
                                        onClick={() => selectEpScene(e.id, s.id)}>
                                        <span className="es-st">{s.no} {s.title}</span><span className="es-n">{s.shots.length} 镜</span>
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
                                    {scene.status === "review"
                                        ? <button onClick={() => mutate((p) => {
                                            const s = p.episodes.find((x) => x.id === ep.id)?.scenes.find((x) => x.id === scene.id);
                                            if (s) s.status = "draft";
                                        }, `场 ${scene.no} 撤回送审`)}><Undo2 size={13} />撤回送审</button>
                                        : <button onClick={() => mutate((p) => {
                                            const s = p.episodes.find((x) => x.id === ep.id)?.scenes.find((x) => x.id === scene.id);
                                            if (s) { s.status = "review"; s.shots.forEach((sh) => { if (sh.status === "locked") sh.needsReview = true; }); }
                                        }, `场 ${scene.no} 剧本送审`)}>本场送审</button>}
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
                                            onClick={() => setShotId(s.id)}>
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
                                            <div className="es-shot-side">
                                                <div className="es-srow"><span>首帧</span><b>{sel ? "已入选" : "未生成"}</b></div>
                                                <div className="es-srow"><span>生成候选</span><b>{s.candidates.length}</b></div>
                                                <div className="es-srow"><span>送剪辑</span><b>{s.sentToEdit ? "已送" : "未送"}</b></div>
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
                                    ? <button onClick={() => patchAsset({ status: "draft" }, `${asset.name} 撤回送审`)}><Undo2 size={13} />撤回送审</button>
                                    : <button onClick={() => patchAsset({ status: "review" }, `${asset.name} 送审`)}>送审</button>}
                                <button className="es-primary" onClick={() => patchAsset({ status: "locked" }, `${asset.name} 定版`)}>
                                    <Lock size={13} />定版并锁</button>
                                <button onClick={() => patchAsset({ status: "void" }, `${asset.name} 作废`)}>作废</button>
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
                                        {v.status === "review" && <button onClick={() => setPromptStatus(v.id, "draft")}>撤回送审</button>}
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

                            </>}
                            {secHead("shot-cands", "生成候选（V1 手动登记，V3 画布回填）")}
                            {!closedSec["shot-cands"] && <>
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
                            </>}
                        </>
                        <>
                            <div className="es-actions">
                                {shot.status === "review"
                                    ? <button onClick={() => { patchShot({ status: "draft" }, `镜 ${shot.no} 撤回送审`); setNotice(`镜 ${shot.no} 已撤回送审，回到草稿`); }}><Undo2 size={13} />撤回送审</button>
                                    : <button onClick={() => { patchShot({ status: "review" }, `镜 ${shot.no} 送审`); setNotice(`镜 ${shot.no} 已送审`); }}>送审本镜</button>}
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
                        <div className="es-chat-title">对话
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
                            {chatTarget.permission === "split" && "（本批只标记，不自动落镜）"}
                            {chatTarget.permission === "read" && "（回复只展示）"} · 通讯录配置在设置 → Agent配置 · 文本模型在下方「模型」面板选，出稿进待审</div>
                    </div>
                    {chatOnline === false && (
                        <p className="es-offline">{chatTarget.builtin
                            ? "队列服务没在跑，对话栏离线。队列随 Everboard 本地服务自动带起，重启 Everboard 后再回来发话；仍离线就看服务日志里「EverScript 对话队列」几行。管理功能不受影响。"
                            : `${chatTarget.name} 未连接：对方队列没开通、没在跑，或不在同一 Tailscale 私有网。把开通指引发给对方，对方队列起来后这里会自动变已连接。`}</p>
                    )}
                    <div className="es-chat-log" ref={chatLogRef}>
                        {(chat.length === 0 || showStarters) && <div className="es-starters">
                            <h3>和 {chatTarget.name} 聊聊创作想法</h3>
                            <p>自动带当前集 / 场 / 镜上下文 · 产物只进待审，定版由你拍</p>
                            {STARTERS.map((st) => (
                                <button key={st.title} className="es-starter" onClick={() => void sendChat(st.prompt)}>
                                    <span><b>{st.title}</b><small>{st.sub}</small></span><ChevronRight size={15} />
                                </button>
                            ))}
                        </div>}
                        {chat.slice(-30).map((m, i, arr) => {
                            const prev = arr[i - 1];
                            const showCtx = m.role === "user" && m.context &&
                                !(prev?.role === "user" && prev.context === m.context);
                            const showName = m.role !== "user" && prev?.role === "user";
                            const converted = m.role !== "user" && project.pendingDrafts.some(
                                (d) => d.author === chatTarget.name && d.text === m.text && d.state === "pending");
                            return (
                                <div key={m.id} className={`es-msg-row${m.role === "user" ? " es-me" : ""}`}>
                                    {showCtx && <div className="es-ctx">{m.context}</div>}
                                    {showName && <div className="es-who2">{chatTarget.name}</div>}
                                    <div className="es-msg">{m.text}</div>
                                    {m.role !== "user" && chatTarget.permission !== "read" && (
                                        <button className="es-msg-act" disabled={converted}
                                            title="把这条回复转成待审对照稿（署名该联系人），在制片看板批准或驳回；不直接落正文"
                                            onClick={() => toPendingDraft(m)}>
                                            {converted ? "已转待审" : "转待审对照稿"}</button>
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
                        <span className="es-ctx-chip">当前上下文：{contextLabel}
                            {selSkill && <> · 技能：{selSkill.name}
                                <button className="es-chip-x" aria-label="取消技能" onClick={() => setSelSkill(null)}><X size={11} /></button></>}
                            {modelSel.text && <> · 文本模型已选</>}</span>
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
                                placeholder={`跟 ${chatTarget.name} 说…（自动带${shot ? `镜 ${shot.no}` : "当前场"}上下文）`}
                                onChange={(e) => setChatInput(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendChat(); } }} />
                            <button className="es-primary es-send" onClick={() => void sendChat()} disabled={!chatInput.trim()}>
                                <Send size={13} />发送</button>
                        </div>
                    </div>
                </div>}
                </>}
            </aside>
            </div>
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
