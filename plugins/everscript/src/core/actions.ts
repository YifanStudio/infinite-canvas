// 结构化写回协议：对话回复（Cooper/其他 Muse/文本模型）附
// ```everscript-actions JSON``` 标记块，插件解析校验后落成待审卡，
// Liu 逐项通过才进正文，驳回丢弃，署名来源，任何 AI 不能定版。
// 解析失败如实提示，消息本身不吞。
import type { AssetKind, PendingAction, PromptKind} from "./model";

export const ACTIONS_PROTOCOL_HINT = [
"【写回协议】",
"如需把产物落进剧本创作，除正常回复外，在回复末尾附一个标记块（JSON，字段按需）：",
"```everscript-actions",
'{"actions":[',
'{"type":"shots","episodeNo":"1","sceneNo":"1-3","shots":[{"no":"11","shotSize":"近景","camera":"固定","durationSec":4,"action":"动作","dialogue":"台词","assets":["温叙","舞蹈教室"]}]},',
'{"type":"script","episodeNo":"1","sceneNo":"1-3","text":"改后的本场剧本全文"},',
'{"type":"asset","kind":"character|scene|prop|rule","name":"资产名","summary":"摘要","detail":"小传/妆造卡/说明"},',
'{"type":"prompt","shotNo":"09","kind":"firstFrame|video|negative|voice","text":"提示词全文"}',
"]}",
"```",
"这些只会落成待审卡，由 Liu 逐项通过才进正文；不要声称已定版。没有结构化产物时不要附标记块。",
].join("\n");

const BLOCK_RE = /```everscript-actions\s*\n?([\s\S]*?)```/g;
const ASSET_KINDS = ["character", "scene", "prop", "rule"];
const PROMPT_KINDS = ["firstFrame", "video", "negative", "voice"];
const str = (v: unknown) => typeof v === "string"? v.trim(): "";

function validate(raw: unknown): PendingAction | string {
if (!raw || typeof raw!== "object") return "条目不是对象";
const a = raw as Record<string, unknown>;
if (a.type === "shots") {
if (!Array.isArray(a.shots) ||!a.shots.length) return "shots 缺少镜列表";
const shots = [];
for (const s of a.shots as Record<string, unknown>[]) {
if (!s || typeof s!== "object" ||!str(s.action)) return "镜缺少 action";
shots.push({
no: str(s.no), shotSize: str(s.shotSize) || "中景", camera: str(s.camera) || "固定",
durationSec: Number(s.durationSec) > 0? Number(s.durationSec): 4,
action: str(s.action), dialogue: str(s.dialogue), scriptText: str(s.scriptText),
assets: Array.isArray(s.assets)? s.assets.map(str).filter(Boolean): [],
});
}
return { type: "shots", episodeNo: str(a.episodeNo), sceneNo: str(a.sceneNo), shots};
}
if (a.type === "script") {
if (!str(a.text)) return "script 缺少 text";
return { type: "script", episodeNo: str(a.episodeNo), sceneNo: str(a.sceneNo), text: str(a.text)};
}
if (a.type === "asset") {
if (!ASSET_KINDS.includes(String(a.kind))) return "asset kind 不合法";
if (!str(a.name)) return "asset 缺少 name";
return { type: "asset", kind: a.kind as AssetKind, name: str(a.name),
summary: str(a.summary), detail: str(a.detail)};
}
if (a.type === "prompt") {
if (!PROMPT_KINDS.includes(String(a.kind))) return "prompt kind 不合法";
if (!str(a.text)) return "prompt 缺少 text";
return { type: "prompt", shotNo: str(a.shotNo), kind: a.kind as PromptKind, text: str(a.text)};
}
return `未知 type：${String(a.type)}`;
}

export interface ParsedActions { actions: PendingAction[]; errors: string[]; cleanText: string}
export function parseActions(text: string): ParsedActions {
const actions: PendingAction[] = []; const errors: string[] = [];
let found = false;
const cleanText = text.replace(BLOCK_RE, (_m, body: string) => {
found = true;
try {
const data = JSON.parse(body.trim());
const list = Array.isArray(data)? data: data?.actions;
if (!Array.isArray(list)) { errors.push("标记块缺少 actions 数组"); return "";}
for (const item of list) {
const v = validate(item);
if (typeof v === "string") errors.push(v); else actions.push(v);
}
} catch (e) {
errors.push(`JSON 解析失败：${e instanceof Error? e.message: String(e)}`);
}
return "";
}).trim();
return { actions, errors: found? errors: [], cleanText: cleanText || text};
}

export const ACTION_LABEL: Record<PendingAction["type"], string> = {
shots: "待审镜卡", script: "待审剧本对照", asset: "待审资产", prompt: "待审提示词版本",
};
export function actionSummary(a: PendingAction): string {
if (a.type === "shots") return a.shots.map((s) =>
`镜 ${s.no || "?"}（${s.shotSize} · ${s.camera} · ${s.durationSec} 秒）${s.action}` +
`${s.dialogue? `\n台词：${s.dialogue}`: ""}${s.assets.length? `\n引用资产：${s.assets.join("、")}`: ""}`
).join("\n\n");
if (a.type === "script") return a.text;
if (a.type === "asset") return `${a.name}${a.summary? `：${a.summary}`: ""}${a.detail? `\n${a.detail}`: ""}`;
return `镜 ${a.shotNo || "?"} · ${a.kind}\n${a.text}`;
}
