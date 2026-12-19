// Muse 通讯录配置：设置层数据，独立于工程数据（不进工程 JSON 导出），
// 将来打包独立程序时同一套设置模块带走。渠道类 AI（DeepSeek 等）走宿主渠道配置，
// 与本通讯录同属设置层；对话框只筛选/切换已启用的 agent。
export type Permission = "read" | "draft" | "split";
export const PERMISSION_LABEL: Record<Permission, string> = { read: "只读", draft: "写待审候选", split: "拆镜 / 转写"};
export interface Contact {
id: string; name: string; host: string; role: string;
permission: Permission; enabled: boolean; builtin?: boolean;
}
export const COOPER: Contact = { id: "cooper", name: "Cooper", host: "127.0.0.1:18741",
role: "主对话 · 审稿与合并", permission: "draft", enabled: true, builtin: true};
const KEY = "everscript:contacts";
export function loadContacts(): Contact[] {
try {
const saved = JSON.parse(localStorage.getItem(KEY) || "[]") as Contact[];
return [COOPER,...saved.filter((c) => c && c.id!== "cooper" && c.name && c.host)
.map((c) => ({...c, enabled: c.enabled!== false}))];
} catch { return [COOPER];}
}
export function saveContacts(list: Contact[]) {
try { localStorage.setItem(KEY, JSON.stringify(list.filter((c) =>!c.builtin)));}
catch { /* 本机配置不可写只影响下次打开 */}
}
export const contactsSignature = () => { try { return localStorage.getItem(KEY) || "";} catch { return "";}};
export const INVITE_TEXT = `
想请你的 Muse 接进我的剧本台对话栏，互相审稿/给候选意见。开通方法：
1. 你的电脑装 Tailscale 并登录，和我加入同一私有网（或批准我的设备进你的私有网）；队列只走私有网，不暴露公网。
2. 运行 EverScript 的队列服务 bridge/queue_server.mjs（随 Everboard 本地服务自动带起，或手动 node queue_server.mjs；须在 Tailscale 启动后再启动，才监听私有网地址）。端口默认 18741。
3. 你的 Muse 侧设一个每 5 秒轮询的 hook：GET http://<你的私有网IP>:18741/pending 取新消息，回复 POST /reply {text, reply_to} 写回。回复只作候选意见，进我的待审区，我拍板才落正文，任何 AI 不能定版。
4. 把你的私有网 IP:18741 和 Muse 名字发我，我在剧本台设置里添加并选权限（只读 / 写待审候选 / 拆镜转写）。
需要你和你的 Muse 都同意接入；不同意或想断开，随时停队列或把我移出私有网即可。`;
