// 设置 → Agent配置 → Muse 通讯录：AI/Agent 配置统一在设置层。
// 渠道类 AI（DeepSeek 等）走渠道配置，Muse 通讯录与 MCP Agent 配置并列在本页；
// 剧本台对话页签只切换已启用的 agent。联系人独立于工程数据，只存本机，
// 将来打包独立程序同一套设置模块带走。数据键与 EverScript 插件共用。
import { useEffect, useState} from "react";
import { Button} from "@infinite-canvas/plugin-sdk/ui/button";
import { Input} from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@infinite-canvas/plugin-sdk/ui/select";
import { Copy, Pencil, Trash2, UserPlus} from "lucide-react";
import { toast} from "sonner";
import { workbenchMessageOptions} from "@workbench/components/ui/sonner";

type Permission = "read" | "draft" | "split";
const PERMISSION_LABEL: Record<Permission, string> = { read: "只读", draft: "写待审候选", split: "拆镜 / 转写"};
interface Contact { id: string; name: string; host: string; role: string; permission: Permission; enabled: boolean; builtin?: boolean}
const COOPER: Contact = { id: "cooper", name: "Cooper", host: "127.0.0.1:18741", role: "主对话 · 审稿与合并", permission: "draft", enabled: true, builtin: true};
const KEY = "everscript:contacts";
const INVITE_TEXT = `
想请你的 Muse 接进我的剧本台对话栏，互相审稿/给候选意见。开通方法：
1. 你的电脑装 Tailscale 并登录，和我加入同一私有网（或批准我的设备进你的私有网）；队列只走私有网，不暴露公网。
2. 运行 EverScript 的队列服务 bridge/queue_server.mjs（随 Everboard 本地服务自动带起，或手动 node queue_server.mjs；须在 Tailscale 启动后再启动，才监听私有网地址）。端口默认 18741。
3. 你的 Muse 侧设一个每 5 秒轮询的 hook：GET http://<你的私有网IP>:18741/pending 取新消息，回复 POST /reply {text, reply_to} 写回。回复只作候选意见，进我的待审区，我拍板才落正文，任何 AI 不能定版。
4. 把你的私有网 IP:18741 和 Muse 名字发我，我在 Everboard 设置 → Agent配置 → Muse 通讯录里添加并选权限（只读 / 写待审候选 / 拆镜转写）。
需要你和你的 Muse 都同意接入；不同意或想断开，随时停队列或把我移出私有网即可。`;

function loadContacts(): Contact[] {
try {
const saved = JSON.parse(localStorage.getItem(KEY) || "[]") as Contact[];
return [COOPER,...saved.filter((c) => c && c.id!== "cooper" && c.name && c.host)
.map((c) => ({...c, enabled: c.enabled!== false}))];
} catch { return [COOPER];}
}

export function ConfigMuseContacts() {
const [contacts, setContacts] = useState<Contact[]>(loadContacts);
const [online, setOnline] = useState<Record<string, boolean | null>>({});
const [form, setForm] = useState<{ id?: string; name: string; host: string; role: string; permission: Permission} | null>(null);
const apply = (list: Contact[], msg?: string) => {
setContacts(list);
try { localStorage.setItem(KEY, JSON.stringify(list.filter((c) =>!c.builtin)));} catch { /* 本机配置不可写只影响下次 */}
if (msg) toast.success(msg, workbenchMessageOptions.success);
};
useEffect(() => {
let stop = false;
const probe = () => contacts.forEach(async (c) => {
try {
const r = await fetch(`http://${c.host}/thread`, { signal: AbortSignal.timeout(3000)});
if (!stop) setOnline((p) => ({...p, [c.id]: r.ok}));
} catch { if (!stop) setOnline((p) => ({...p, [c.id]: false}));}
});
probe();
const t = setInterval(probe, 5000);
return () => { stop = true; clearInterval(t);};
}, [contacts]);
const submit = () => {
if (!form) return;
const name = form.name.trim();
const host = form.host.trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
if (!name) { toast.error("联系人名字不能为空", workbenchMessageOptions.error); return;}
if (!/^[a-zA-Z0-9.-]+:\d{1,5}$/.test(host) || Number(host.split(":")[1]) > 65535) {
toast.error("队列地址格式不对，应为 私有网IP:端口，如 100.64.0.2:18741", workbenchMessageOptions.error); return;
}
if (form.id) apply(contacts.map((c) => c.id === form.id? {...c, name, host, role: form.role.trim(), permission: form.permission}: c),
`已更新联系人 ${name}，剧本台对话区自动生效`);
else apply([...contacts, { id: Math.random().toString(36).slice(2, 10), name, host, role: form.role.trim(), permission: form.permission, enabled: true}],
`已添加 ${name} 并启用，剧本台对话区可切换`);
setForm(null);
};
const copyInvite = async () => {
try { await navigator.clipboard.writeText(INVITE_TEXT); toast.success("开通指引已复制，可直接发给对方", workbenchMessageOptions.success);}
catch { toast.error("复制失败，浏览器没给剪贴板权限", workbenchMessageOptions.error);}
};
return (
<section className="flex min-w-0 flex-col gap-3" aria-labelledby="muse-contacts">
<div>
<h3 id="muse-contacts" className="text-sm font-semibold">Muse 通讯录</h3>
<p className="mt-1 text-xs leading-5 text-muted-foreground">
Cooper 是内置默认主对话，不可删、不可停用；其他 Muse 逐个添加，启用的才出现在剧本台对话区供切换，
送审收件人跟随对话对象。联系人只存本机、不进工程导出。任何联系人不能定版，
其他 Muse 稿子只作候选，由 Cooper 合并或你拍板。
</p>
</div>
<div className="flex flex-col gap-1">
{contacts.map((c) => (
<div key={c.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-(--settings-hover)">
<span className={`size-2 shrink-0 rounded-full ${online[c.id]? "bg-emerald-500": "bg-muted-foreground/50"}`} />
<span className="min-w-0 flex-1">
<span className="flex items-center gap-2 text-sm font-medium">{c.name}
{c.builtin && <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">内置 · 主对话</span>}</span>
<span className="block truncate text-xs text-muted-foreground">
{c.role || "未填角色"} · {PERMISSION_LABEL[c.permission]} · {c.host} · {online[c.id]? "已连接": "未连接"}</span>
</span>
{!c.builtin && <>
<label className="flex shrink-0 cursor-pointer items-center gap-1 text-xs text-muted-foreground" title="启用后出现在剧本台对话区">
<input type="checkbox" checked={c.enabled}
onChange={(e) => apply(contacts.map((x) => x.id === c.id? {...x, enabled: e.target.checked}: x))} />
启用</label>
<Button type="button" variant="ghost" size="xs" aria-label={`编辑 ${c.name}`} title="编辑联系人"
onClick={() => setForm({ id: c.id, name: c.name, host: c.host, role: c.role, permission: c.permission})}>
<Pencil aria-hidden className="size-3.5" /></Button>
<Button type="button" variant="ghost" size="xs" aria-label={`删除 ${c.name}`} title="删除联系人（不影响对方队列）"
onClick={() => apply(contacts.filter((x) => x.id!== c.id), `已删除联系人 ${c.name}`)}>
<Trash2 aria-hidden className="size-3.5" /></Button>
</>}
</div>
))}
</div>
{form? <div className="flex flex-col gap-3 rounded-xl border border-border p-3">
<div className="grid gap-3 sm:grid-cols-2">
<label className="grid gap-1.5 text-xs font-medium">名字
<Input value={form.name} placeholder="如 Sunny 的 Muse" onChange={(e) => setForm({...form, name: e.target.value})} /></label>
<label className="grid gap-1.5 text-xs font-medium">队列地址
<Input value={form.host} placeholder="私有网IP:18741" onChange={(e) => setForm({...form, host: e.target.value})} /></label>
<label className="grid gap-1.5 text-xs font-medium">角色说明
<Input value={form.role} placeholder="如 审稿 / 拆镜候选" onChange={(e) => setForm({...form, role: e.target.value})} /></label>
<label className="grid gap-1.5 text-xs font-medium">权限
<Select value={form.permission} onValueChange={(v) => setForm({...form, permission: v as Permission})}>
<SelectTrigger aria-label="权限"><SelectValue /></SelectTrigger>
<SelectContent>{(Object.keys(PERMISSION_LABEL) as Permission[]).map((k) =>
<SelectItem key={k} value={k}>{PERMISSION_LABEL[k]}</SelectItem>)}</SelectContent>
</Select></label>
</div>
<p className="text-xs leading-5 text-muted-foreground">
对方须先开通：装 Tailscale 与你同一私有网、运行同样的队列服务（bridge/queue_server.mjs）、
其 Muse 侧 hook 轮询回复，并经对方及其主人同意。EverScript 单方面拉不进来。
</p>
<div className="flex flex-wrap gap-2">
<Button type="button" size="sm" onClick={submit}>{form.id? "保存联系人": "添加并启用"}</Button>
<Button type="button" variant="ghost" size="sm" onClick={() => setForm(null)}>取消</Button>
<Button type="button" variant="ghost" size="sm" onClick={() => void copyInvite()}>
<Copy aria-hidden className="size-3.5" />复制开通指引发给对方</Button>
</div>
</div>: <div className="flex flex-wrap gap-2">
<Button type="button" variant="outline" size="sm"
onClick={() => setForm({ name: "", host: "", role: "", permission: "draft"})}>
<UserPlus aria-hidden className="size-3.5" />添加其他 Muse</Button>
<Button type="button" variant="ghost" size="sm" onClick={() => void copyInvite()}>
<Copy aria-hidden className="size-3.5" />复制开通指引</Button>
</div>}
</section>
);
}
