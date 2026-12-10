import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { ChannelModel, ModelChannel, ModelGroup } from "@infinite-canvas/shared/channels";
import { encodeGroupModel, useConfigStore, type AiConfig } from "./use-config-store";
import { useAgentStore } from "./use-agent-store";
import { useAgentChatStore } from "./use-agent-chat-store";

/** Agent 页签与可注册的 Agent 连接类型。Claude / Codex 是对话页签，DeepSeek / Agnes 是可添加的模型连接。 */
export type AgentKind = "claude" | "codex" | "deepseek" | "agnes";
export type AgentTab = "claude" | "codex";
export const agentKindLabels: Record<AgentKind, string> = { claude: "Claude", codex: "Codex", deepseek: "DeepSeek", agnes: "Agnes" };
export type AgentModelFormat = "anthropic" | "openai";
export const agentFormatLabels: Record<AgentModelFormat, string> = { anthropic: "Anthropic 兼容", openai: "OpenAI 兼容" };
/** 接口格式决定文本调用脚本：Anthropic 兼容走 Messages 协议，OpenAI 兼容走 Responses 协议。 */
export const agentFormatScriptId: Record<AgentModelFormat, string> = { anthropic: "anthropic-text", openai: "openai-text" };

/** 一条 Agent 连接就是一个渠道（名字、服务地址、分组密钥与模型），这里只记它属于哪个 Agent 与验证状态。 */
export type AgentConnectionEntry = { channelId: string; agent: AgentKind; verified: boolean; verifiedAt?: string };

type AgentConnectionStore = {
    entries: AgentConnectionEntry[];
    activeChannelIds: Partial<Record<AgentKind, string>>;
    register: (channelId: string, agent: AgentKind) => void;
    unregister: (channelId: string) => void;
    setActive: (agent: AgentKind, channelId: string | null) => void;
    setVerified: (channelId: string, verified: boolean) => void;
};

export const useAgentConnectionStore = create<AgentConnectionStore>()(persist((set) => ({
    entries: [],
    activeChannelIds: {},
    register: (channelId, agent) => set((state) => ({
        entries: state.entries.some((item) => item.channelId === channelId)
            ? state.entries.map((item) => item.channelId === channelId ? { ...item, agent } : item)
            : [...state.entries, { channelId, agent, verified: false }],
    })),
    unregister: (channelId) => set((state) => ({
        entries: state.entries.filter((item) => item.channelId !== channelId),
        activeChannelIds: Object.fromEntries(Object.entries(state.activeChannelIds).filter(([, id]) => id !== channelId)),
    })),
    setActive: (agent, channelId) => set((state) => ({ activeChannelIds: { ...state.activeChannelIds, [agent]: channelId ?? undefined } })),
    setVerified: (channelId, verified) => set((state) => ({
        entries: state.entries.map((item) => item.channelId === channelId ? { ...item, verified, verifiedAt: verified ? new Date().toISOString() : undefined } : item),
    })),
}), { name: "infinite-canvas:agent_connections", partialize: (state) => ({ entries: state.entries, activeChannelIds: state.activeChannelIds }) }));

export type AgentConnectionInfo = { entry: AgentConnectionEntry; channel: ModelChannel; group: ModelGroup; model: ChannelModel };

/** 取某个 Agent 当前启用的连接（首个分组、首个模型）。未注册或渠道已删时返回 null。 */
export function activeAgentConnection(config: AiConfig, agent: AgentKind): AgentConnectionInfo | null {
    const { entries, activeChannelIds } = useAgentConnectionStore.getState();
    const channelId = activeChannelIds[agent];
    if (!channelId) return null;
    const entry = entries.find((item) => item.channelId === channelId);
    const channel = config.channels.find((item) => item.id === channelId);
    const group = channel?.groups[0];
    const model = group?.models[0];
    if (!entry || !channel || !group || !model) return null;
    return { entry, channel, group, model };
}

export function activeAgentConnectionModel(config: AiConfig, agent: AgentKind): string {
    const info = activeAgentConnection(config, agent);
    return info ? encodeGroupModel(info.group.id, info.model.name) : "";
}

/** 密钥只显示后四位；本地模式页面收不到密钥原文时只显示“已保存”。 */
export function describeApiKey(apiKey: string, hasApiKey?: boolean): string {
    if (apiKey) return apiKey.length <= 4 ? "****" : `****${apiKey.slice(-4)}`;
    return hasApiKey ? "已保存" : "未填写";
}

export type AgentModelPreset = { id: string; label: string; agent: AgentKind; format: AgentModelFormat; baseUrl: string; model: string; extraModels: string[]; maxTokens?: number; modelHint?: string };

/** 快捷填写只填地址与模型名，API Key 始终由用户自己输入。 */
export const AGENT_MODEL_PRESETS: AgentModelPreset[] = [
    { id: "deepseek", label: "DeepSeek", agent: "deepseek", format: "anthropic", baseUrl: "https://api.deepseek.com/anthropic", model: "deepseek-flash", extraModels: ["deepseek-v4-pro"], maxTokens: 1048576 },
    { id: "agnes", label: "Agnes", agent: "agnes", format: "openai", baseUrl: "https://apihub.agnes-ai.com/v1", model: "agnes-2.5-flash", extraModels: [], maxTokens: 524288 },
    { id: "kimi", label: "Kimi", agent: "claude", format: "anthropic", baseUrl: "https://api.moonshot.cn/anthropic", model: "", extraModels: [], modelHint: "模型名见 Kimi 文档「Claude Code 接入」" },
    { id: "glm", label: "智谱 GLM", agent: "claude", format: "anthropic", baseUrl: "https://open.bigmodel.cn/api/anthropic", model: "", extraModels: [], modelHint: "模型名见 GLM 文档" },
    { id: "anthropic", label: "Anthropic 官方 API", agent: "claude", format: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-5", extraModels: [] },
    { id: "custom", label: "自定义填写", agent: "claude", format: "anthropic", baseUrl: "", model: "", extraModels: [] },
];

/** 切换 Claude / Codex 页签：切到该页签最近的对话（没有则开新草稿），并把对话模型换成该页签启用的连接。 */
export function switchAgentTab(agent: AgentTab, projectId: string) {
    useAgentStore.getState().setAgentState({ agentTab: agent });
    useAgentChatStore.getState().selectAgentThread(projectId, agent);
    const model = activeAgentConnectionModel(useConfigStore.getState().config, agent);
    if (model) useConfigStore.getState().updateConfig("textModel", model);
}
