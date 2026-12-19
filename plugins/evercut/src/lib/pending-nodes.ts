// 「加入 EverCut 时间线」待加入队列：节点工具条/右键菜单写入 ctx.storage，
// 剪辑台页面打开时读取消费。队列项只存节点引用，不存媒体本体。
import type { PluginStorage, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";

export const PENDING_NODES_KEY = "pending-nodes";
export const PROJECT_AUTOSAVE_KEY = "project-autosave";
/** projectData 域 id：宿主 projectDomainDeclarationSchema 只允许 [a-z0-9-]，不能带冒号；
 *  贡献 id 仍为 evercut:timeline，read/save 的 domain 参数用这个值。 */
export const TIMELINE_DOMAIN = "timeline";

export interface PendingNode {
    nodeId: string;
    title: string;
    storageKey?: string;
    url?: string;
    durationMs?: number;
    width?: number;
    height?: number;
    projectId?: string;
    queuedAt: string;
}

/** 从画布节点提取队列项；非视频节点或没有媒体引用时返回 null。 */
export function pendingFromNode(node: ReadonlyCanvasNode, projectId?: string): PendingNode | null {
    if (node.type !== "video") return null;
    const meta = node.metadata;
    const storageKey = meta?.storageKey || undefined;
    // 视频节点的媒体地址在 metadata.content（见宿主 canvas-node-factory），storageKey 优先。
    const url = meta?.content && /^https?:|^blob:|^data:/.test(meta.content) ? meta.content : undefined;
    if (!storageKey && !url) return null;
    return {
        nodeId: node.id,
        title: node.title || "画布视频",
        storageKey,
        url,
        durationMs: meta?.durationMs,
        width: meta?.naturalWidth,
        height: meta?.naturalHeight,
        projectId,
        queuedAt: new Date().toISOString(),
    };
}

export async function enqueuePendingNode(storage: PluginStorage, item: PendingNode): Promise<void> {
    const queue = (await storage.get<PendingNode[]>(PENDING_NODES_KEY)) ?? [];
    // 同一节点重复点「加入」只保留最新一条，避免剪辑台重复上轨。
    await storage.set(PENDING_NODES_KEY, [...queue.filter((q) => q.nodeId !== item.nodeId), item]);
}
