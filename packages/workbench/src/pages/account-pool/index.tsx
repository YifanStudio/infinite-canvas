import { useState } from "react";
import { AlertDialog } from "radix-ui";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { ListEmpty } from "@workbench/components/ui/list-empty";
import { MAX_POOL_ACCOUNTS, useAccountPoolStore, type MuseAccountInput } from "@workbench/stores/use-account-pool-store";

// 账号池：备用 Muse 账号的手动登记与切换。
// 只登记备用账号，绝不登记主账号；一次只启用一个，切换全靠手动；
// 不保存密码与任何登录凭证，不自动分配、不并行生成、不自动登录、不做 Cookie 导入。
export default function AccountPoolPage() {
    const accounts = useAccountPoolStore((state) => state.accounts);
    const activeId = useAccountPoolStore((state) => state.activeId);
    const addAccount = useAccountPoolStore((state) => state.addAccount);
    const updateAccount = useAccountPoolStore((state) => state.updateAccount);
    const removeAccount = useAccountPoolStore((state) => state.removeAccount);
    const setEnabled = useAccountPoolStore((state) => state.setEnabled);
    const setActive = useAccountPoolStore((state) => state.setActive);
    const [remark, setRemark] = useState("");
    const [emailHint, setEmailHint] = useState("");
    const [quotaNotes, setQuotaNotes] = useState("");
    const [editingId, setEditingId] = useState<string | null>(null);
    const [draft, setDraft] = useState<MuseAccountInput>({ remark: "", emailHint: "", quotaNotes: "" });
    const [deletingId, setDeletingId] = useState<string | null>(null);

    const full = accounts.length >= MAX_POOL_ACCOUNTS;
    const active = accounts.find((item) => item.id === activeId && item.enabled) ?? null;
    const deleting = accounts.find((item) => item.id === deletingId) ?? null;

    const submit = () => {
        if (!addAccount({ remark, emailHint, quotaNotes })) return;
        setRemark("");
        setEmailHint("");
        setQuotaNotes("");
    };

    return <main className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-stone-800 dark:text-stone-100">
        <header className="shrink-0 px-4 pt-6 sm:px-6">
            <h1 className="m-0 text-2xl font-semibold text-stone-950 dark:text-stone-100">账号池</h1>
            <p className="mt-1 text-sm text-muted-foreground">手动管理备用 Muse 账号；一次只启用一个，额度用完手动切换。</p>
            <p className="mt-2 text-sm text-muted-foreground">当前启用：{active ? active.remark : "未选择"} · 已登记 {accounts.length} / {MAX_POOL_ACCOUNTS} 个</p>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            <section aria-label="账号池说明" className="mb-6 rounded-lg border p-4 text-sm leading-6">
                <p className="m-0 font-medium">说明</p>
                <ul className="m-0 mt-2 list-disc pl-5 text-muted-foreground">
                    <li>只登记备用账号，绝不登记主账号。</li>
                    <li>一次只启用一个账号；切换全靠手动，不自动分配、不并行生成、不自动登录。</li>
                    <li>这里不保存密码和任何登录凭证，只记备注名、邮箱提示与额度备注。</li>
                    <li>账号池只做登记与切换记录，不直接调用生成；生成走已配置的官方渠道。豆包走官方 API 渠道（渠道预设里已有），不在这里登记。</li>
                </ul>
            </section>
            <section aria-label="添加备用账号" className="mb-8">
                <h2 className="m-0 mb-3 text-base font-semibold">添加备用账号</h2>
                <div className="flex flex-col gap-3 rounded-lg border p-4">
                    <div className="grid gap-2">
                        <Label htmlFor="pool-remark">备注名</Label>
                        <Input id="pool-remark" type="text" value={remark} onChange={(event) => setRemark(event.target.value)} placeholder="例如：备用号 1" />
                    </div>
                    <div className="grid gap-2">
                        <Label htmlFor="pool-email">邮箱提示</Label>
                        <Input id="pool-email" type="text" value={emailHint} onChange={(event) => setEmailHint(event.target.value)} placeholder="例如：y***@gmail.com（只记提示，不记完整邮箱）" />
                    </div>
                    <div className="grid gap-2">
                        <Label htmlFor="pool-quota">额度备注</Label>
                        <Textarea id="pool-quota" value={quotaNotes} onChange={(event) => setQuotaNotes(event.target.value)} placeholder="例如：本月剩余额度约一半，上次用完是上周" rows={2} />
                    </div>
                    <Button type="button" size="sm" className="self-start" disabled={full || !remark.trim()} title={full ? "最多登记 5 个备用账号" : undefined} onClick={submit}>添加账号</Button>
                    {full ? <p className="m-0 text-xs text-muted-foreground">已达到上限（{MAX_POOL_ACCOUNTS} 个），删掉一个才能再加。</p> : null}
                </div>
            </section>
            <section aria-label="已登记账号">
                <h2 className="m-0 mb-3 text-base font-semibold">已登记账号</h2>
                {accounts.length === 0 ? <ListEmpty className="" text="暂无备用账号" /> : <div className="grid gap-3 sm:grid-cols-2">
                    {accounts.map((account) => {
                        const isActive = account.id === activeId;
                        const editing = editingId === account.id;
                        return <article key={account.id} className="flex flex-col gap-3 rounded-lg border p-4">
                            <div className="flex items-center justify-between gap-2">
                                {editing
                                    ? <Input type="text" value={draft.remark} onChange={(event) => setDraft({ ...draft, remark: event.target.value })} aria-label="备注名" />
                                    : <h3 className="m-0 text-sm font-medium">{account.remark}</h3>}
                                <span className="shrink-0 text-xs text-muted-foreground">{isActive ? "启用中" : account.enabled ? "未启用" : "已停用"}</span>
                            </div>
                            {editing ? <>
                                <Input type="text" value={draft.emailHint} onChange={(event) => setDraft({ ...draft, emailHint: event.target.value })} placeholder="邮箱提示" aria-label="邮箱提示" />
                                <Textarea value={draft.quotaNotes} onChange={(event) => setDraft({ ...draft, quotaNotes: event.target.value })} placeholder="额度备注" rows={2} aria-label="额度备注" />
                                <div className="flex gap-2">
                                    <Button type="button" size="sm" disabled={!draft.remark.trim()} onClick={() => { updateAccount(account.id, draft); setEditingId(null); }}>保存</Button>
                                    <Button type="button" variant="outline" size="sm" onClick={() => setEditingId(null)}>取消</Button>
                                </div>
                            </> : <>
                                <p className="m-0 text-sm text-muted-foreground">邮箱：{account.emailHint || "未填"}</p>
                                <p className="m-0 whitespace-pre-wrap text-sm text-muted-foreground">额度：{account.quotaNotes || "未填"}</p>
                                <div className="flex flex-wrap items-center gap-2">
                                    <label className="flex items-center gap-2 text-sm">
                                        <Switch size="sm" aria-label={`启用${account.remark}`} checked={account.enabled} onCheckedChange={(checked) => setEnabled(account.id, checked)} />启用
                                    </label>
                                    <Button type="button" variant="outline" size="sm" disabled={!account.enabled || isActive} title={!account.enabled ? "先启用该账号才能设为当前" : undefined} onClick={() => setActive(account.id)}>{isActive ? "当前账号" : "设为当前"}</Button>
                                    <Button type="button" variant="ghost" size="sm" onClick={() => { setDraft({ remark: account.remark, emailHint: account.emailHint, quotaNotes: account.quotaNotes }); setEditingId(account.id); }}>
                                        <Pencil aria-hidden className="size-4" />编辑
                                    </Button>
                                    <Button type="button" variant="ghost" size="sm" aria-label={`删除${account.remark}`} title="删除该账号" onClick={() => setDeletingId(account.id)}>
                                        <Trash2 aria-hidden className="size-4" />
                                    </Button>
                                </div>
                            </>}
                        </article>;
                    })}
                </div>}
            </section>
        </div>
        <AlertDialog.Root open={deleting !== null} onOpenChange={(open) => { if (!open) setDeletingId(null); }}>
            <AlertDialog.Portal>
                <AlertDialog.Overlay className="fixed inset-0 z-[1000] bg-black/45" onClick={() => setDeletingId(null)} />
                <AlertDialog.Content className="workbench-dialog generation-workspace-controls fixed left-1/2 top-1/2 z-[1000] w-[calc(100%_-_16px)] max-w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-lg bg-(--workbench-elevated-panel) px-6 py-5 text-(--workbench-elevated-text) outline-none">
                    <AlertDialog.Title className="mb-2 pr-8 text-base font-semibold leading-6">删除该账号？</AlertDialog.Title>
                    <AlertDialog.Description className="text-sm text-stone-500">
                        {deleting ? `将从账号池里移除「${deleting.remark}」，只删除这条登记记录，不影响账号本身。` : ""}
                    </AlertDialog.Description>
                    <footer className="mt-3 flex justify-end gap-2">
                        <AlertDialog.Cancel asChild><Button variant="outline">取 消</Button></AlertDialog.Cancel>
                        <Button variant="destructive" onClick={() => { if (deleting) removeAccount(deleting.id); setDeletingId(null); }}>删 除</Button>
                    </footer>
                </AlertDialog.Content>
            </AlertDialog.Portal>
        </AlertDialog.Root>
    </main>;
}
