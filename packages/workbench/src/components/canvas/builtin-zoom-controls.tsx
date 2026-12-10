import { useSyncExternalStore } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { toast } from "sonner";
import { Compass, Download, Focus, HelpCircle } from "lucide-react";
import type { PluginMenu, PluginMenuItemContentProps } from "@infinite-canvas/plugin-sdk";
import { canvasApply, menus } from "@infinite-canvas/plugin-sdk/builtin";
import { PluginError } from "@infinite-canvas/shared/plugins";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import type { CanvasViewController } from "@workbench/lib/canvas/canvas-view";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { hostActions, hostContext } from "@workbench/lib/canvas/host-actions";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";

function CanvasZoomScale({ ctx, canvas, theme, setZoom }: PluginMenuItemContentProps & { setZoom: (scale: number) => void }) {
    const scale = useSyncExternalStore(canvas.subscribe, canvas.getSnapshot).viewport.k;
    const failed = (error: unknown) => {
        console.error("[canvas] viewport controls", error);
        if (!ctx.signal.aborted && !canvas.signal.aborted && !(error instanceof PluginError && ["PLUGIN_INACTIVE", "PLUGIN_SCOPE_CLOSED", "PLUGIN_PROJECT_CHANGED"].includes(error.code))) toast.error("暂时无法调整画布视图，请重试。", workbenchMessageOptions.error);
    };
    return <>
        <Tooltip>
            <TooltipTrigger asChild data-canvas-no-zoom><input
                type="range"
                min="5"
                max="500"
                step="1"
                value={Math.round(scale * 100)}
                className="w-24"
                style={{ accentColor: theme.node.activeStroke }}
                onChange={(event) => { try { setZoom(Number(event.target.value) / 100); } catch (error) { failed(error); } }}
                aria-label="放大/缩小画布"
            /></TooltipTrigger>
            <TooltipContent side="top" className="z-[1100]" data-canvas-no-zoom>放大/缩小画布</TooltipContent>
        </Tooltip>
        <span className="w-10 text-right text-xs tabular-nums" style={{ color: theme.node.muted }}>{Math.round(scale * 100)}%</span>
    </>;
}

function CanvasSelectionBar({ ctx, canvas, theme }: PluginMenuItemContentProps) {
    const snapshot = useSyncExternalStore(canvas.subscribe, canvas.getSnapshot);
    const selectedIds = snapshot.selection.nodeIds;
    const total = snapshot.nodes.length;
    if (!total) return null;
    const selectAll = () => {
        ctx.commands.execute(canvasApply, { ops: [{ type: "select_nodes", ids: snapshot.nodes.map((node) => node.id) }] }, { scope: canvas.scope, signal: canvas.signal }).catch((error) => {
            console.error("[canvas] selection bar", error);
            if (!ctx.signal.aborted && !canvas.signal.aborted) toast.error("暂时无法全选，请重试。", workbenchMessageOptions.error);
        });
    };
    const exportSelected = async () => {
        if (!selectedIds.length) return;
        const notice = toast.loading("正在导出选中元素…", { className: "workbench-message", duration: Infinity });
        try {
            await hostActions.canvasExportNodes({ nodeIds: [...selectedIds] }, ctx.signal);
            if (!ctx.signal.aborted) toast.success(`已导出 ${selectedIds.length} 个元素`, workbenchMessageOptions.success);
        } catch (error) {
            if (!ctx.signal.aborted) { console.error("[canvas] export selected nodes", error); toast.error("所选元素未能完整导出，请确认元素和原文件仍可用后重试。", workbenchMessageOptions.error); }
        } finally { toast.dismiss(notice); }
    };
    return <div className="absolute bottom-[calc(100%+8px)] left-0 flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border px-2 text-xs shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}>
        <button type="button" onClick={selectAll} className="rounded-md px-2 py-1.5 font-medium transition hover:bg-black/5 dark:hover:bg-white/10">全选</button>
        <span className="opacity-45">已选 {selectedIds.length}</span>
        <button type="button" onClick={() => void exportSelected()} disabled={!selectedIds.length} className="ml-1 flex items-center gap-1.5 rounded-md px-2 py-1.5 font-semibold transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"><Download className="size-3.5" />导出选中</button>
    </div>;
}

export function registerCanvasZoomControls(session: CanvasSession, view: CanvasViewController, getShortcutsOpen: () => boolean) {
    const signal = AbortSignal.any([session.signal, view.scope.signal]);
    signal.throwIfAborted();
    if (view.scope.projectId !== session.projectId) throw new PluginError("PLUGIN_PROJECT_CHANGED");
    const setZoom = (scale: number) => view.setZoom(scale, hostContext(session).canvas!);
    const Scale = (props: PluginMenuItemContentProps) => <CanvasZoomScale {...props} setZoom={setZoom} />;
    const menu: PluginMenu = {
        id: "builtin:canvas-zoom-controls",
        locations: ["canvas.zoomControls"],
        transform: ({ canvas, items }) => {
            if (signal.aborted || canvas.projectId !== session.projectId) return items;
            const { miniMapOpen } = view.getSnapshot();
            return [
                { id: "builtin:zoom:selection-bar", type: "content", title: "选中栏", Content: CanvasSelectionBar },
                { id: "builtin:zoom:minimap", type: "action", title: miniMapOpen ? "关闭小地图" : "打开小地图", active: miniMapOpen, icon: <Compass className="size-4" />, run: () => view.setMiniMap(!view.getSnapshot().miniMapOpen) },
                { id: "builtin:zoom:reset", type: "action", title: "重置视图", icon: <Focus className="size-4" />, run: () => view.resetViewport(hostContext(session).canvas!) },
                { id: "builtin:zoom:scale", type: "content", title: "画布缩放", Content: Scale },
                { id: "builtin:zoom:shortcuts", type: "action", title: "快捷键", active: getShortcutsOpen(), icon: <HelpCircle className="size-4" />, run: () => hostActions.canvasOpenShortcuts() },
                ...items,
            ];
        },
    };
    const dispose = builtinPlugin.extensions.contribute(menus, { id: menu.id, value: menu });
    const release = () => {
        signal.removeEventListener("abort", release);
        dispose();
    };
    signal.addEventListener("abort", release, { once: true });
    if (signal.aborted) release();
    return release;
}
