import { useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Download, KeyRound, LoaderCircle, Trash2 } from "lucide-react";

import { ModelExecutionError, modelErrorMessages } from "@infinite-canvas/shared/model-http";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { runModelCall } from "@workbench/services/api/model-plugin";
import { listCallScripts } from "@workbench/stores/use-call-script-store";
import { createModelChannel, createModelGroup, encodeGroupModel, updateChannels, useConfigStore } from "@workbench/stores/use-config-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { AGENT_MODEL_PRESETS, agentFormatLabels, agentFormatScriptId, agentKindLabels, describeApiKey, useAgentConnectionStore, type AgentKind, type AgentModelFormat } from "@workbench/stores/use-agent-connection-store";

type TestState = { status: "idle" | "testing" | "ok" | "error"; message?: string };

/** Agent 模型切换：快捷填写、添加模型（多连接手动切换）、Claude Code 安装与会员登录入口。凭据只保存在本地，密钥只显示后四位。 */
export function AgentModelSwitch({ onBack }: { onBack: () => void }) {
    const config = useConfigStore((state) => state.config);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const entries = useAgentConnectionStore((state) => state.entries);
    const activeChannelIds = useAgentConnectionStore((state) => state.activeChannelIds);
    const [presetId, setPresetId] = useState("custom");
    const [name, setName] = useState("");
    const [agent, setAgent] = useState<AgentKind>("claude");
    const [format, setFormat] = useState<AgentModelFormat>("anthropic");
    const [baseUrl, setBaseUrl] = useState("");
    const [model, setModel] = useState("");
    const [extraModels, setExtraModels] = useState("");
    const [apiKey, setApiKey] = useState("");
    const [maxTokens, setMaxTokens] = useState("");
    const [test, setTest] = useState<TestState>({ status: "idle" });
    const [saving, setSaving] = useState(false);
    const probe = useRef<AbortController | null>(null);
    const preset = AGENT_MODEL_PRESETS.find((item) => item.id === presetId);
    const canTest = Boolean(baseUrl.trim() && model.trim() && apiKey.trim()) && !saving;
    const canSave = Boolean(name.trim() && baseUrl.trim() && model.trim()) && !saving;

    const applyPreset = (id: string) => {
        const next = AGENT_MODEL_PRESETS.find((item) => item.id === id);
        if (!next) return;
        setPresetId(id);
        setAgent(next.agent);
        setFormat(next.format);
        setBaseUrl(next.baseUrl);
        setModel(next.model);
        setExtraModels(next.extraModels.join("，"));
        setMaxTokens(next.maxTokens ? String(next.maxTokens) : "");
        setTest({ status: "idle" });
    };

    const runTest = async () => {
        if (!canTest) return;
        probe.current?.abort();
        const controller = new AbortController();
        probe.current = controller;
        setTest({ status: "testing" });
        try {
            const scriptId = agentFormatScriptId[format];
            const script = listCallScripts().find((item) => item.id === scriptId);
            if (!script) throw new Error("缺少文本调用脚本，请检查脚本设置。");
            const maxTokensValue = Number(maxTokens);
            await runModelCall({
                capability: "text",
                script: script.source,
                config: {
                    groupId: "probe", model: model.trim(), baseUrl: baseUrl.trim().replace(/\/+$/, ""), apiKey: apiKey.trim(),
                    systemPrompt: "", reasoningEffort: "auto", scriptId, script: script.source,
                    agentSettings: Number.isFinite(maxTokensValue) && maxTokensValue > 0 ? { contextWindow: Math.round(maxTokensValue) } : undefined,
                },
                messages: [{ role: "user", content: "你好" }],
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            setTest({ status: "ok", message: "连接成功，模型可以正常回复。" });
        } catch (error) {
            if (controller.signal.aborted) return;
            setTest({ status: "error", message: error instanceof ModelExecutionError ? modelErrorMessages[error.code] ?? error.message : error instanceof Error ? error.message : "连接失败" });
        }
    };

    const save = async () => {
        if (!canSave) return;
        setSaving(true);
        try {
            const maxTokensValue = Number(maxTokens);
            const contextWindow = Number.isFinite(maxTokensValue) && maxTokensValue > 0 ? Math.round(maxTokensValue) : undefined;
            const scriptId = agentFormatScriptId[format];
            const names = [model.trim(), ...extraModels.split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean)];
            const channel = createModelChannel({
                name: name.trim(), baseUrl: baseUrl.trim().replace(/\/+$/, ""),
                groups: [createModelGroup({
                    name: "默认分组", apiKey: apiKey.trim(), hasApiKey: Boolean(apiKey.trim()),
                    models: [...new Set(names)].map((item) => ({ name: item, capability: "text" as const, scriptId, agentSettings: contextWindow ? { contextWindow } : undefined })),
                })],
            });
            const group = channel.groups[0];
            await updateChannels([...useConfigStore.getState().config.channels, channel]);
            const store = useAgentConnectionStore.getState();
            store.register(channel.id, agent);
            store.setActive(agent, channel.id);
            if (test.status === "ok") store.setVerified(channel.id, true);
            useConfigStore.getState().updateConfig("textModel", encodeGroupModel(group.id, model.trim()));
            toast.success(`已保存并使用：${name.trim()}`, workbenchMessageOptions.success);
            onBack();
        } catch {
            toast.error("保存失败，请检查连接后重试。", workbenchMessageOptions.error);
        } finally {
            setSaving(false);
        }
    };

    const removeConnection = async (channelId: string, label: string) => {
        useAgentConnectionStore.getState().unregister(channelId);
        await updateChannels(useConfigStore.getState().config.channels.filter((channel) => channel.id !== channelId));
        toast.success(`已删除连接：${label}`, workbenchMessageOptions.success);
    };

    const useConnection = (channelId: string, agentKind: AgentKind) => {
        const target = useConfigStore.getState().config.channels.find((channel) => channel.id === channelId);
        const group = target?.groups[0];
        const first = group?.models[0];
        if (!target || !group || !first) return;
        useAgentConnectionStore.getState().setActive(agentKind, channelId);
        useConfigStore.getState().updateConfig("textModel", encodeGroupModel(group.id, first.name));
        toast.success(`已切换到：${target.name}`, workbenchMessageOptions.success);
        onBack();
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
            <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="size-4" />返回聊天</Button>
                <h3 className="text-sm font-medium">切换 / 添加模型</h3>
            </div>

            <section className="flex flex-col gap-2" aria-label="快捷填写">
                <p className="text-xs" style={{ color: theme.node.muted }}>快捷填写只填地址与模型名，API Key 需要自己输入。</p>
                <div className="flex flex-wrap gap-1.5">
                    {AGENT_MODEL_PRESETS.map((item) => (
                        <Button key={item.id} type="button" variant={presetId === item.id ? "secondary" : "outline"} size="xs" onClick={() => applyPreset(item.id)}>{item.label}</Button>
                    ))}
                </div>
            </section>

            <section className="flex flex-col gap-2" aria-label="添加模型">
                <h4 className="text-sm font-medium">添加模型</h4>
                <label className="grid gap-1 text-xs">名字<Input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 DeepSeek 1" /></label>
                <div className="grid grid-cols-2 gap-2">
                    <label className="grid gap-1 text-xs">Agent
                        <Select value={agent} onValueChange={(value) => setAgent(value as AgentKind)}>
                            <SelectTrigger aria-label="Agent"><SelectValue /></SelectTrigger>
                            <SelectContent position="popper" align="start" data-canvas-shortcuts-ignore className="workbench-dialog">
                                {(Object.keys(agentKindLabels) as AgentKind[]).map((item) => <SelectItem key={item} value={item}>{agentKindLabels[item]}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </label>
                    <label className="grid gap-1 text-xs">接口格式
                        <Select value={format} onValueChange={(value) => setFormat(value as AgentModelFormat)}>
                            <SelectTrigger aria-label="接口格式"><SelectValue /></SelectTrigger>
                            <SelectContent position="popper" align="start" data-canvas-shortcuts-ignore className="workbench-dialog">
                                {(Object.keys(agentFormatLabels) as AgentModelFormat[]).map((item) => <SelectItem key={item} value={item}>{agentFormatLabels[item]}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </label>
                </div>
                <label className="grid gap-1 text-xs">接口地址<Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://" inputMode="url" /></label>
                <label className="grid gap-1 text-xs">模型名<Input value={model} onChange={(event) => setModel(event.target.value)} placeholder={preset?.modelHint ?? "填写模型名"} /></label>
                <label className="grid gap-1 text-xs">其他可选型号（多个用逗号隔开）<Input value={extraModels} onChange={(event) => setExtraModels(event.target.value)} placeholder="选填" /></label>
                <label className="grid gap-1 text-xs">API Key
                    <Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="只保存在本地" autoComplete="off" />
                </label>
                <label className="grid gap-1 text-xs">最大上下文 Tokens<Input type="number" min={1} step={1} value={maxTokens} onChange={(event) => setMaxTokens(event.target.value)} placeholder="选填" /></label>
                <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={!canTest || test.status === "testing"} onClick={() => void runTest()}>
                        {test.status === "testing" ? <LoaderCircle className="size-4 animate-spin" /> : null}测试
                    </Button>
                    <Button type="button" size="sm" disabled={!canSave} onClick={() => void save()}>保存并使用</Button>
                </div>
                <p role="status" className="text-xs" style={{ color: theme.node.muted }}>
                    {test.status === "testing" ? "正在测试连接…" : test.status === "ok" ? test.message : test.status === "error" ? test.message : "测试会发起一次最小文本调用，用于确认地址、密钥与模型可用。"}
                </p>
            </section>

            <section className="flex flex-col gap-2" aria-label="已注册的连接">
                <h4 className="text-sm font-medium">已注册的连接</h4>
                {entries.length ? (Object.keys(agentKindLabels) as AgentKind[]).map((kind) => {
                    const list = entries.filter((entry) => entry.agent === kind);
                    if (!list.length) return null;
                    return (
                        <div key={kind} className="flex flex-col gap-1.5">
                            <p className="text-xs font-medium">{agentKindLabels[kind]}</p>
                            {list.map((entry) => {
                                const channel = config.channels.find((item) => item.id === entry.channelId);
                                const group = channel?.groups[0];
                                const first = group?.models[0];
                                if (!channel || !group || !first) return null;
                                const active = activeChannelIds[kind] === entry.channelId;
                                return (
                                    <div key={entry.channelId} className="flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2" style={{ borderColor: theme.node.stroke }}>
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-medium">{channel.name}{active ? "（使用中）" : ""}</p>
                                            <p className="truncate text-xs" style={{ color: theme.node.muted }}>{first.name} · {channel.baseUrl}</p>
                                            <p className="truncate text-xs" style={{ color: theme.node.muted }}>
                                                <KeyRound className="mr-1 inline size-3" aria-hidden />密钥 {describeApiKey(group.apiKey, group.hasApiKey)} · {entry.verified ? "已验证" : "未验证"}
                                            </p>
                                        </div>
                                        <div className="flex shrink-0 gap-1">
                                            <Button type="button" variant="ghost" size="xs" disabled={active} onClick={() => useConnection(entry.channelId, kind)}>使用</Button>
                                            <Button type="button" variant="ghost" size="xs" aria-label={`删除连接：${channel.name}`} onClick={() => void removeConnection(entry.channelId, channel.name)}><Trash2 className="size-3.5" /></Button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    );
                }) : <p className="text-xs" style={{ color: theme.node.muted }}>还没有注册的连接，用上面的表单添加。</p>}
            </section>

            <section className="flex flex-col gap-2" aria-label="Claude Code">
                <h4 className="text-sm font-medium">Claude Code</h4>
                <p className="text-xs" style={{ color: theme.node.muted }}>一键安装需要桌面版，网页版无法安装 Claude Code 命令行。</p>
                <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" size="sm" disabled title="一键安装需要桌面版"><Download className="size-4" />一键安装</Button>
                    <Button type="button" variant="ghost" size="sm" disabled title="会员登录需要桌面版">Claude Pro / Max 会员登录</Button>
                </div>
            </section>

            <section className="flex flex-col gap-2" aria-label="Codex 会员登录">
                <h4 className="text-sm font-medium">Codex</h4>
                <p className="text-xs" style={{ color: theme.node.muted }}>ChatGPT 会员登录需要桌面版，网页版暂不支持浏览器授权登录。</p>
                <Button type="button" variant="outline" size="sm" disabled title="会员登录需要桌面版" className="self-start">ChatGPT 会员登录</Button>
            </section>
        </div>
    );
}
