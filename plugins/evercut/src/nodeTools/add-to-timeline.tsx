import { Scissors } from "lucide-react";
import type { NodeToolContribution } from "@infinite-canvas/plugin-sdk";
import { enqueuePendingNode, pendingFromNode } from "../lib/pending-nodes";

// 视频节点悬浮工具条按钮：把节点写入待加入队列，打开「剪辑台」页面即自动上轨。
// CanvasNodeContext 自带 storage（插件私有命名空间），与页面 ctx.storage 同一份。
export const addToTimelineTool: NodeToolContribution = {
    resolve: (ctx) => {
        const item = pendingFromNode(ctx.node, ctx.scope.projectId);
        if (!item) return null;
        return {
            title: "加入 EverCut 时间线",
            label: "加入剪辑台",
            icon: <Scissors size={16} />,
            run: () => enqueuePendingNode(ctx.storage, item),
        };
    },
};
