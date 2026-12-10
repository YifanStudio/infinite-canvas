import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { ListEmpty } from "@workbench/components/ui/list-empty";

// 发布账号正式页面：平台列表 + 发布记录。
// 网页版暂不支持账号登录（登录要在桌面版的官方浏览器窗口中完成），
// 因此名称输入与登录按钮均为禁用状态，不做假登录、不虚构已登录账号。
const platforms = [
    { id: "douyin", name: "抖音" },
    { id: "weixin-channels", name: "视频号" },
    { id: "tiktok", name: "TikTok" },
    { id: "youtube", name: "YouTube" },
    { id: "x", name: "X" },
    { id: "bilibili", name: "B站" },
    { id: "toutiao", name: "今日头条" },
    { id: "kuaishou", name: "快手" },
] as const;

export default function AccountsPage() {
    return <main className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-stone-800 dark:text-stone-100">
        <header className="shrink-0 px-4 pt-6 sm:px-6">
            <h1 className="m-0 text-2xl font-semibold text-stone-950 dark:text-stone-100">发布账号</h1>
            <p className="mt-1 text-sm text-muted-foreground">把成片一键发布到各平台前，先在这里登录你的发布账号。</p>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            <section aria-label="登录说明" className="mb-6 rounded-lg border p-4 text-sm leading-6">
                <p className="m-0 font-medium">登录说明</p>
                <ul className="m-0 mt-2 list-disc pl-5 text-muted-foreground">
                    <li>登录信息只保存在本机，不会上传。</li>
                    <li>登录在官方浏览器窗口中完成，本软件不会收到你的密码。</li>
                    <li>建议先用小号测试，确认无误后再登录常用账号。</li>
                    <li>网页版暂不支持账号登录，需要桌面版。</li>
                </ul>
            </section>
            <section aria-label="发布平台">
                <h2 className="m-0 mb-3 text-base font-semibold">发布平台</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                    {platforms.map((platform) => <article key={platform.id} className="flex flex-col gap-3 rounded-lg border p-4">
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="m-0 text-sm font-medium">{platform.name}</h3>
                            <span className="text-xs text-muted-foreground">未登录</span>
                        </div>
                        <Input
                            type="text"
                            disabled
                            placeholder="登录后填写账号备注名"
                            title="登录需要桌面版，登录后可填写账号备注名"
                            aria-label={`${platform.name}账号备注名`}
                        />
                        <Button type="button" variant="outline" size="sm" disabled title="登录需要桌面版" className="self-start">登录新账号</Button>
                    </article>)}
                </div>
            </section>
            <section aria-label="发布记录" className="mt-8">
                <h2 className="m-0 mb-3 text-base font-semibold">发布记录</h2>
                <ListEmpty className="" text="暂无发布记录" />
            </section>
        </div>
    </main>;
}
