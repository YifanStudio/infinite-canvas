// EverScript 剧本台数据模型：项目 → 篇章/季 → 集 → 场 → 镜，镜为最小生产单位。
// 审阅门：状态只有草稿/待审/已定版/已作废；AI 产物只进待审对照，批准才落正文。
// 资产引用制：镜只存资产 id，正本媒体走 storageKey + source，与 EverCut 同口径。
export type Status = "draft" | "review" | "locked" | "void";
export const STATUS_LABEL: Record<Status, string> = { draft: "草稿", review: "待审", locked: "已定版", void: "已作废" };
export type PromptKind = "firstFrame" | "video" | "negative" | "voice";
export const PROMPT_KINDS: { kind: PromptKind; label: string }[] = [
    { kind: "firstFrame", label: "首帧图" }, { kind: "video", label: "视频" },
    { kind: "negative", label: "负面" }, { kind: "voice", label: "声音" },
];
export type AssetKind = "character" | "scene" | "prop" | "rule";
export const ASSET_KIND_LABEL: Record<AssetKind, string> = { character: "人物", scene: "场景", prop: "道具", rule: "世界规则 / 口径" };

export interface PromptVersion {
    id: string; version: number; text: string; author: string;
    status: Status; createdAt: string; note?: string;
}
export interface Candidate { id: string; label: string; note?: string; platform?: string; link?: string; selected: boolean; createdAt: string }
export interface Shot {
    id: string; no: string; status: Status; needsReview?: boolean;
    scriptText: string; shotSize: string; camera: string; durationSec: number;
    action: string; dialogue: string;
    prompts: Record<PromptKind, PromptVersion[]>;
    assetRefs: string[]; candidates: Candidate[]; sentToEdit: boolean;
}
export interface Scene { id: string; no: string; title: string; status: Status; script: string; shots: Shot[] }
export interface Episode { id: string; no: string; title: string; status: Status; arcId?: string; scenes: Scene[] }
export interface Arc { id: string; title: string }
export interface Asset {
    id: string; kind: AssetKind; name: string; status: Status;
    summary: string; detail: string;
    source?: { projectId: string; nodeId: string; storageKey: string };
    updatedAt: string;
}
/** 结构化写回待审卡：对话回复附 everscript-actions 标记块解析落卡，批准才进正文。 */
export type PendingAction =
    | { type: "shots"; episodeNo: string; sceneNo: string;
        shots: { no: string; shotSize: string; camera: string; durationSec: number;
            action: string; dialogue: string; scriptText: string; assets: string[] }[] }
    | { type: "script"; episodeNo: string; sceneNo: string; text: string }
    | { type: "asset"; kind: AssetKind; name: string; summary: string; detail: string }
    | { type: "prompt"; shotNo: string; kind: PromptKind; text: string };

/** 待审对照稿：AI/对话产物先进这里，Liu 批准才落正文（提示词新版本/镜卡/剧本/资产）。 */
export interface PendingDraft {
    id: string; author: string; createdAt: string; context: string;
    targetShotId?: string; promptKind?: PromptKind; text: string;
    state: "pending" | "approved" | "rejected";
    action?: PendingAction; sourceMsgId?: string;
    targetEpId?: string; targetSceneId?: string;
}
export interface ScriptProject {
    schemaVersion: 1; id: string; name: string; updatedAt: string;
    arcs: Arc[]; episodes: Episode[]; assets: Asset[]; pendingDrafts: PendingDraft[];
    history: { at: string; what: string }[];
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const now = () => new Date().toISOString();
const emptyPrompts = (): Record<PromptKind, PromptVersion[]> => ({ firstFrame: [], video: [], negative: [], voice: [] });

export function newShot(no: string): Shot {
    return { id: uid(), no, status: "draft", scriptText: "", shotSize: "中景", camera: "固定",
        durationSec: 4, action: "", dialogue: "", prompts: emptyPrompts(), assetRefs: [], candidates: [], sentToEdit: false };
}
export function newScene(no: string, title = "新场"): Scene {
    return { id: uid(), no, title, status: "draft", script: "", shots: [] };
}
export function newEpisode(no: string, title = "未命名集"): Episode {
    return { id: uid(), no, title, status: "draft", scenes: [newScene(`${no}-1`, "第一场")] };
}
export function createProject(name = "未命名项目"): ScriptProject {
    return { schemaVersion: 1, id: uid(), name, updatedAt: now(), arcs: [], episodes: [], assets: [], pendingDrafts: [], history: [] };
}

export function allShots(p: ScriptProject): { ep: Episode; scene: Scene; shot: Shot }[] {
    const out: { ep: Episode; scene: Scene; shot: Shot }[] = [];
    for (const ep of p.episodes) for (const scene of ep.scenes) for (const shot of scene.shots) out.push({ ep, scene, shot });
    return out;
}
export function assetById(p: ScriptProject, id: string) { return p.assets.find((a) => a.id === id); }
export function refCount(p: ScriptProject, assetId: string) {
    return allShots(p).filter(({ shot }) => shot.assetRefs.includes(assetId)).length;
}
/** 镜引用的未定版资产（审阅门红字警告的来源）。 */
export function unfinalizedRefs(p: ScriptProject, shot: Shot): Asset[] {
    return shot.assetRefs.map((id) => assetById(p, id)).filter((a): a is Asset => !!a && a.status !== "locked");
}
export function latestPrompt(shot: Shot, kind: PromptKind): PromptVersion | undefined {
    const list = shot.prompts[kind].filter((v) => v.status !== "void");
    return list[list.length - 1];
}
export function logHistory(p: ScriptProject, what: string) {
    p.history = [{ at: now(), what }, ...p.history].slice(0, 100);
}

/** 《归途》第 1 集示例（效果稿数据），仅演示版式，不代表大纲 v3 或武器已定版。 */
export function sampleProject(): ScriptProject {
    const p = createProject("归途旅行社");
    const arc: Arc = { id: uid(), title: "学院篇" };
    p.arcs = [arc];
    const wenxu: Asset = { id: uid(), kind: "character", name: "温叙", status: "review",
        summary: "23 岁 · 甜酷 · 礼仪老师伪装 / 捉鬼师", updatedAt: now(),
        detail: "小传：归途旅行社头牌捉鬼师，甜为伪装、酷为真本事；规矩是没弄清鬼滞留原因不下死手，标志台词「同学，下课了」。\n脸配方：待定版（设计在前、生成在后，先妆造卡后抽脸）。\n妆造卡：礼仪老师装束 / 夜里华服两套，待裁定。" };
    const dance: Asset = { id: uid(), kind: "scene", name: "舞蹈教室", status: "draft",
        summary: "整面镜墙 · 夜戏主场景", updatedAt: now(), detail: "贵族学院舞蹈教室，整面镜墙，夜，冷白顶光。" };
    const whip: Asset = { id: uid(), kind: "prop", name: "红绸长鞭", status: "review",
        summary: "系腰作华服腰带 · 鞭梢小金铃", updatedAt: now(),
        detail: "设计图已出：系腰作华服装饰腰带，展开为正红丝绸金滚边，鞭梢小金铃。待 Liu 裁定定版、换白玉折扇或再做手持图。" };
    const rule: Asset = { id: uid(), kind: "rule", name: "渡鬼规矩", status: "locked",
        summary: "没弄清滞留原因不下死手", updatedAt: now(),
        detail: "每集具名鬼按痕迹→名字→正脸亮相，打完渡完其故事。内部合规术语不端给观众。" };
    p.assets = [wenxu, dance, whip, rule];
    const pv = (version: number, text: string, author: string, status: Status, note?: string): PromptVersion =>
        ({ id: uid(), version, text, author, status, createdAt: now(), note });
    const s8 = newShot("08");
    Object.assign(s8, { status: "locked" as Status, needsReview: true, shotSize: "中景", camera: "缓推", durationSec: 5,
        scriptText: "温叙推开舞蹈教室的门，镜墙里的人影比她慢半拍。",
        action: "温叙推开舞蹈教室的门，镜墙里的人影比她慢半拍。", assetRefs: [wenxu.id, dance.id],
        candidates: [{ id: uid(), label: "首帧候选 1", selected: true, createdAt: now() }] });
    s8.prompts.firstFrame = [pv(1, "[温叙定妆正本 · 脸配方锁定] 23 岁女生推开舞蹈教室的门，整面镜墙，镜中人影慢半拍。夜，冷白顶光，写实电影感，9:16。", "Cooper 转写", "locked")];
    const s9 = newShot("09");
    Object.assign(s9, { status: "review" as Status, shotSize: "近景", camera: "固定", durationSec: 4,
        scriptText: "她笑了一下，镜中人没有笑。温叙：同学，下课了。",
        action: "温叙对镜微笑，镜中人面无表情，缓缓抬手。", dialogue: "温叙：同学，下课了。",
        assetRefs: [wenxu.id, dance.id, whip.id] });
    s9.prompts.firstFrame = [
        pv(2, "温叙对镜微笑，镜中人同步微笑。", "Cooper 转写", "void", "镜中人同步，已作废"),
        pv(3, "[温叙定妆正本 · 脸配方锁定] 23 岁女生，甜酷，礼仪老师装束，站在整面镜墙前对镜微笑；镜中倒影面无表情、动作慢半拍。夜，冷白顶光，写实电影感，9:16。", "Cooper 转写", "review"),
    ];
    const s10 = newShot("10");
    Object.assign(s10, { shotSize: "全景", camera: "横移", durationSec: 6,
        scriptText: "镜墙碎裂，数道人影从碎片里同时转头看她。",
        action: "镜墙碎裂，数道人影从碎片里同时转头看她。", assetRefs: [wenxu.id, dance.id] });
    const scene: Scene = { id: uid(), no: "1-3", title: "舞蹈教室 · 夜", status: "review",
        script: "整面镜墙。温叙站在镜前，镜中的她慢了半拍才抬起头。\n她笑了一下，镜中人没有笑。\n温叙：同学，下课了。",
        shots: [s8, s9, s10] };
    p.episodes = [
        { id: uid(), no: "1", title: "镜子里的人", status: "review", arcId: arc.id, scenes: [
            { id: uid(), no: "1-1", title: "归途旅行社 接单", status: "draft", script: "", shots: [] },
            { id: uid(), no: "1-2", title: "学院 礼仪课", status: "draft", script: "", shots: [] },
            scene,
        ] },
        { id: uid(), no: "2", title: "（大纲未定）", status: "draft", arcId: arc.id, scenes: [] },
    ];
    logHistory(p, "载入《归途》第 1 集示例（仅演示）");
    return p;
}

// ---- Markdown 导出 / 导入 ----
export function exportMarkdown(p: ScriptProject): string {
    const lines: string[] = [`# ${p.name}`, ""];
    for (const ep of p.episodes) {
        lines.push(`## 第 ${ep.no} 集《${ep.title}》（${STATUS_LABEL[ep.status]}）`, "");
        for (const scene of ep.scenes) {
            lines.push(`### ${scene.no} ${scene.title}（${STATUS_LABEL[scene.status]}）`, "");
            if (scene.script) lines.push(scene.script, "");
            if (scene.shots.length) {
                lines.push("| 镜号 | 景别 | 运镜 | 时长 | 动作 | 台词 | 状态 |", "|---|---|---|---|---|---|---|");
                for (const s of scene.shots)
                    lines.push(`| ${s.no} | ${s.shotSize} | ${s.camera} | ${s.durationSec}s | ${s.action.replace(/\|/g, "｜")} | ${s.dialogue.replace(/\|/g, "｜")} | ${STATUS_LABEL[s.status]}${s.needsReview ? "·需复核" : ""} |`);
                lines.push("");
                for (const s of scene.shots) {
                    const refs = s.assetRefs.map((id) => assetById(p, id)?.name ?? id).join("、");
                    lines.push(`#### 镜 ${s.no} 提示词包`, refs ? `引用资产：${refs}` : "引用资产：无");
                    for (const { kind, label } of PROMPT_KINDS) {
                        const v = latestPrompt(s, kind);
                        if (v) lines.push(`- ${label} v${v.version}（${STATUS_LABEL[v.status]}，${v.author}）：${v.text}`);
                    }
                    lines.push("");
                }
            }
        }
    }
    if (p.assets.length) {
        lines.push("## 资产库", "");
        for (const a of p.assets) lines.push(`- [${ASSET_KIND_LABEL[a.kind]}] ${a.name}（${STATUS_LABEL[a.status]}）：${a.summary}`);
        lines.push("");
    }
    return lines.join("\n");
}

/** 导入 Markdown 大纲建集：# 项目名，## 第X集《标题》，### 场号 标题，其余正文进场剧本。 */
export function importMarkdown(text: string): ScriptProject {
    const p = createProject("导入项目");
    let ep: Episode | null = null; let scene: Scene | null = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        const h1 = line.match(/^#\s+(.+)/); const h2 = line.match(/^##\s+(.+)/); const h3 = line.match(/^###\s+(.+)/);
        if (h1 && !h2) { p.name = h1[1].trim(); continue; }
        if (h2 && !h3) {
            const m = h2[1].match(/第\s*(\S+?)\s*集[《\s]*(.*?)[》\s]*$/);
            ep = { id: uid(), no: m?.[1] ?? String(p.episodes.length + 1), title: m?.[2] || h2[1].trim(), status: "draft", scenes: [] };
            p.episodes.push(ep); scene = null; continue;
        }
        if (h3) {
            if (!ep) { ep = newEpisode("1"); ep.scenes = []; p.episodes.push(ep); }
            const m = h3[1].match(/^(\d+-\d+)\s*(.*)$/);
            scene = { id: uid(), no: m?.[1] ?? `${ep.no}-${ep.scenes.length + 1}`, title: m?.[2] || h3[1].trim(), status: "draft", script: "", shots: [] };
            ep.scenes.push(scene); continue;
        }
        if (line && scene) scene.script += (scene.script ? "\n" : "") + line;
        else if (line && ep && !scene) {
            scene = newScene(`${ep.no}-1`, "正文"); scene.script = line; ep.scenes.push(scene);
        }
    }
    if (!p.episodes.length) p.episodes = [newEpisode("1")];
    logHistory(p, "导入 Markdown 建集");
    return p;
}

export function validateProject(v: unknown): ScriptProject | null {
    if (!v || typeof v !== "object") return null;
    const p = v as ScriptProject;
    if (p.schemaVersion !== 1 || !Array.isArray(p.episodes) || !Array.isArray(p.assets)) return null;
    p.arcs ??= []; p.pendingDrafts ??= []; p.history ??= [];
    return p;
}

/** 提示词包：导出到外部平台（即梦/可灵等）生成用。含四类提示词最新版、引用资产清单与锁定块。 */
export type PackScope = "shot" | "scene" | "episode";
export function buildPromptPack(p: ScriptProject, ep: Episode, scene: Scene, shot: Shot, scope: PackScope, opts: { includeLock?: boolean; includeAssets?: boolean } = {}) {
    const scenes = scope === "episode" ? ep.scenes : [scene];
    const shotPack = (sc: Scene, s: Shot) => {
        const refs = s.assetRefs.map((id) => assetById(p, id)).filter(Boolean) as Asset[];
        return {
            sceneNo: sc.no, sceneTitle: sc.title, shotNo: s.no, status: STATUS_LABEL[s.status],
            shotSize: s.shotSize, camera: s.camera, durationSec: s.durationSec,
            scriptText: s.scriptText, action: s.action, dialogue: s.dialogue,
            prompts: Object.fromEntries(PROMPT_KINDS.map(({ kind, label }) => {
                const v = [...s.prompts[kind]].filter((x) => x.status !== "void").at(-1);
                return [kind, v ? { label, version: v.version, status: STATUS_LABEL[v.status], text: v.text } : { label, version: null, status: "未写", text: "" }];
            })),
            assets: refs.map((a) => ({ name: a.name, kind: ASSET_KIND_LABEL[a.kind], status: STATUS_LABEL[a.status],
                summary: a.summary, lockBlock: opts.includeLock === false ? "" : a.detail, storageKey: a.source?.storageKey ?? null })),
            candidates: s.candidates.map((c) => ({ label: c.label, selected: c.selected })),
        };
    };
    const shots = scenes.flatMap((sc) => (scope === "shot" ? [shot] : sc.shots).map((s) => shotPack(sc, s)));
    const title = scope === "shot" ? `${p.name}-第${ep.no}集-${scene.no}-镜${shot.no}-提示词包`
        : scope === "scene" ? `${p.name}-第${ep.no}集-${scene.no}-整场提示词包`
        : `${p.name}-第${ep.no}集-整集提示词包`;
    const json = { schemaVersion: 1, kind: "everscript-prompt-pack", project: p.name,
        episode: { no: ep.no, title: ep.title }, scope, exportedAt: now(), shots };
    const lines = [`# ${title}`, "", `项目：${p.name} · 第 ${ep.no} 集《${ep.title}》 · 共 ${shots.length} 镜`,
        "用法：把每镜提示词粘到外部平台（即梦/可灵等）生成，引用资产图按清单上传，生成结果回剧本创作镜详情登记候选。", ""];
    for (const s of shots) {
        lines.push(`## ${s.sceneNo} ${s.sceneTitle} · 镜 ${s.shotNo}（${s.status}）`,
            `${s.shotSize} · ${s.camera} · ${s.durationSec} 秒`, "");
        if (s.scriptText) lines.push(`剧本片段：${s.scriptText}`);
        if (s.action) lines.push(`动作：${s.action}`);
        if (s.dialogue) lines.push(`台词：${s.dialogue}`);
        lines.push("", "### 引用资产与锁定块");
        if (opts.includeAssets === false) lines.push("- （本次导出未含资产清单）");
        else if (!s.assets.length) lines.push("- 无引用资产");
        for (const a of opts.includeAssets === false ? [] : s.assets) {
            lines.push(`- ${a.kind}「${a.name}」（${a.status}）${a.storageKey ? ` · 正本图 ${a.storageKey}` : ""}`);
            if (a.summary) lines.push(`  - 概要：${a.summary}`);
            if (a.lockBlock) lines.push(`  - 锁定块：${a.lockBlock}`);
        }
        lines.push("", "### 提示词");
        for (const { kind, label } of PROMPT_KINDS) {
            const v = (s.prompts as Record<string, { version: number | null; status: string; text: string }>)[kind];
            lines.push(`#### ${label}${v.version ? ` v${v.version}（${v.status}）` : "（未写）"}`, v.text || "（未写）", "");
        }
    }
    return { title, md: lines.join("\n"), json: JSON.stringify(json, null, 2), shotCount: shots.length, shots };
}
