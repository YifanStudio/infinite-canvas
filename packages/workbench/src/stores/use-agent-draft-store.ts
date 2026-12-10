import { create } from "zustand";

/** 从画布外写入 Agent 对话草稿的节点引用：菜单点“加入对话”时写入，AgentChat 挂载后消费一次。 */
export type AgentNodeReference = { projectId: string; nonce: number; text: string };

type AgentDraftStore = {
    pendingNodeReference: AgentNodeReference | null;
    addNodeReference: (projectId: string, text: string) => void;
    consumeNodeReference: (nonce: number) => void;
};

let nonce = 0;

export const useAgentDraftStore = create<AgentDraftStore>()((set, get) => ({
    pendingNodeReference: null,
    addNodeReference: (projectId, text) => set({ pendingNodeReference: { projectId, nonce: ++nonce, text } }),
    consumeNodeReference: (nonceToConsume) => { if (get().pendingNodeReference?.nonce === nonceToConsume) set({ pendingNodeReference: null }); },
}));
