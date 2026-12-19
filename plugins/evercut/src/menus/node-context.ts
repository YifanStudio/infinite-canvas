import { createElement } from "react";
import { Scissors } from "lucide-react";
import type { PluginMenu } from "@infinite-canvas/plugin-sdk";
import { enqueuePendingNode, pendingFromNode } from "../lib/pending-nodes";

// 视频节点右键菜单入口，与节点工具条按钮共用同一条待加入队列。
export const nodeContextMenu: PluginMenu = {
    id: "evercut:node-context-menu",
    locations: ["canvas.nodeContext"],
    transform: ({ ctx, canvas, target, items }) => {
        if (target.location !== "canvas.nodeContext") return items;
        const node = canvas.getNodes().find((n) => n.id === target.nodeId);
        const item = node ? pendingFromNode(node, canvas.projectId) : null;
        if (!item) return items;
        return [
            ...items,
            {
                id: "evercut:add-to-timeline",
                type: "action",
                title: "加入 EverCut 时间线",
                description: "打开剪辑台后自动上轨",
                icon: createElement(Scissors, { size: 16 }),
                run: () => enqueuePendingNode(ctx.storage, item),
            },
        ];
    },
};
