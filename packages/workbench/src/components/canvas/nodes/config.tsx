import { useEffect, useState, type CSSProperties } from "react";
import { Image as ImageIcon, LoaderCircle, MessageSquare, Music2, Play, Settings2, Square, Video } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import type { CanvasNodeContentProps } from "@infinite-canvas/plugin-sdk";
import { canvasApply, nodeGenerate, nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { type CanvasGenerationMode, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";

import { ModelPicker } from "@workbench/components/model-picker";
import { defaultConfig, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@workbench/stores/use-config-store";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { CanvasImageSettingsPopover } from "../canvas-image-settings-popover";
import { CanvasFrameSlots } from "../canvas-frame-slots";
import { normalizeVideoModeValue } from "@workbench/components/video-settings-panel";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "../canvas-audio-settings-popover";
import { CanvasVideoSettingsPopover } from "../canvas-video-settings-popover";
import { CanvasTextSettingsPopover } from "../canvas-text-settings-popover";
import { CanvasPromptChipInput } from "../canvas-prompt-chip-input";
import { CanvasNodeReferenceBar } from "../canvas-node-reference-bar";
import { CanvasDialog } from "../canvas-dialog";
import { buildNodeMentionReferences } from "@workbench/lib/canvas/canvas-resource-references";
import { buildNodeGenerationInputs, listNodeImageInputs, type NodeGenerationInput } from "../canvas-node-generation";
import { applyNodeConfigPatch } from "@workbench/lib/canvas/canvas-node-factory";
import { isNodeGenerationStopped } from "@workbench/lib/canvas/confirm-node-stop";
import { hostActions } from "@workbench/lib/canvas/host-actions";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";

const MODES: { value: CanvasGenerationMode; label: string; Icon: typeof ImageIcon }[] = [
    { value: "image", label: "生图", Icon: ImageIcon },
    { value: "text", label: "文本", Icon: MessageSquare },
    { value: "video", label: "视频", Icon: Video },
    { value: "audio", label: "音频", Icon: Music2 },
];

export function ConfigContent({ ctx }: CanvasNodeContentProps) {
    const { node, isGenerating: isRunning } = ctx;
    const nodes = ctx.getNodes();
    const connectedNodes = ctx.getUpstream();
    const mentionReferences = buildNodeMentionReferences(node, nodes, ctx.getConnections(), ctx.scope);
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const mode = node.metadata?.generationMode || "image";
    const config = buildNodeConfig(globalConfig, node, mode);
    const summary = getInputSummary(buildNodeGenerationInputs(node.id, nodes, ctx.getConnections(), "render"));
    const [composerOpen, setComposerOpen] = useState(false);
    const [prompt, setPrompt] = useState(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
    const hasComposerContent = Boolean(prompt.trim());
    const hasAnyInput = Boolean(summary.textCount || summary.imageCount || summary.videoCount || summary.audioCount);
    const canGenerate = hasComposerContent || (mode === "audio" ? summary.textCount > 0 : hasAnyInput);
    const chipStyle = { background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text };
    const report = (error: unknown) => { if (!ctx.scope.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); };
    const onConfigChange = (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        const current = ctx.getNode(nodeId);
        if (!current) return;
        const next = applyNodeConfigPatch(structuredClone(current) as CanvasNodeData, patch);
        const size = next.width !== current.width || next.height !== current.height ? { width: next.width, height: next.height, position: next.position } : undefined;
        void ctx.commands.execute(canvasApply, { ops: [{ type: "update_node", id: nodeId, metadata: patch, patch: size }] }, { scope: ctx.scope }).catch(report);
    };
    const onStartReferenceSelection = (nodeId: string) => { void hostActions.nodeSelectReferences({ nodeId }, ctx.scope.signal).catch(report); };
    const onDisconnectReference = (fromNodeId: string, toNodeId: string) => {
        const ids = ctx.getConnections().filter((edge) => edge.fromNodeId === fromNodeId && edge.toNodeId === toNodeId).map((edge) => edge.id);
        void ctx.commands.execute(canvasApply, { ops: [{ type: "delete_connections", ids }] }, { scope: ctx.scope }).catch(report);
    };

    // Restore prompts only when switching nodes; preserve the current input after generation on the same node.
    useEffect(() => {
        setPrompt(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id]);

    const updatePrompt = (value: string) => {
        setPrompt(value);
        onConfigChange(node.id, { composerContent: value });
    };

    const submit = () => {
        if (!canGenerate || isRunning) return;
        void ctx.commands.execute(nodeGenerate, { nodeId: node.id, mode, prompt }, { scope: ctx.scope }).catch((error) => {
            if (!isNodeGenerationStopped(error)) report(error);
        });
    };

    return (
        <div className="flex h-full w-full flex-col px-3 pb-3 pt-3 text-sm" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between gap-2">
                <div className="shrink-0 text-sm font-semibold">生成配置</div>
                <div className="flex shrink-0 items-center gap-0.5 rounded-lg p-0.5" style={{ background: theme.node.fill }} onMouseDown={(event) => event.stopPropagation()}>
                    {MODES.map(({ value, label, Icon }) => (
                        <button key={value} type="button" className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium" style={mode === value ? { background: theme.toolbar.panel, color: theme.node.text } : { color: theme.node.muted }} onClick={() => onConfigChange(node.id, { generationMode: value })}>
                            <Icon className="size-3.5" />{label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="mb-2 flex flex-wrap gap-1.5">
                <InputChip label="提示词" value={`${summary.textCount} 个`} style={chipStyle} />
                <InputChip label="参考图" value={`${summary.imageCount} 张`} style={chipStyle} />
                <InputChip label="参考视频" value={`${summary.videoCount} 个`} style={chipStyle} />
                <InputChip label="参考音频" value={`${summary.audioCount} 个`} style={chipStyle} />
                <button type="button" className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px]" style={chipStyle} onMouseDown={(event) => event.stopPropagation()} onClick={() => { setPrompt(node.metadata?.composerContent ?? node.metadata?.prompt ?? ""); setComposerOpen(true); }}>
                    <Settings2 className="size-3.5" />组装提示词
                </button>
            </div>

            {mode === "video" && normalizeVideoModeValue(config.videoMode) === "frames" ? (
                <CanvasFrameSlots images={listNodeImageInputs(node.id, nodes, ctx.getConnections())} firstFrameNodeId={node.metadata?.firstFrameNodeId} lastFrameNodeId={node.metadata?.lastFrameNodeId} onChange={(patch) => onConfigChange(node.id, patch)} theme={theme} />
            ) : null}

            <div className="mb-2 grid min-w-0 grid-cols-[minmax(0,1fr)_148px] items-center gap-2" onMouseDown={(event) => event.stopPropagation()}>
                <ModelPicker className="h-10" config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability={mode} onMissingConfig={() => openConfigDialog(true)} fullWidth />
                {mode === "video" ? (
                    <CanvasVideoSettingsPopover config={config} placement="topRight" buttonClassName="!h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))} />
                ) : mode === "image" ? (
                    <CanvasImageSettingsPopover config={config} placement="topRight" buttonClassName="!h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })} />
                ) : mode === "audio" ? (
                    <CanvasAudioSettingsPopover config={config} placement="topRight" buttonClassName="!h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                ) : (
                    <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} placement="topRight" buttonClassName="!h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(_, value) => onConfigChange(node.id, { reasoningEffort: value })} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                )}
            </div>

            <Button
                type="button" variant={isRunning ? "destructive" : "default"}
                className="mt-auto !h-9 !w-full !cursor-pointer !rounded-lg"
                disabled={!isRunning && !canGenerate}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={() => (isRunning ? void ctx.commands.execute(nodeStop, { nodeId: node.id, confirm: true }, { scope: ctx.scope }).catch(report) : submit())}
            >
                <span className="inline-flex items-center gap-1.5">
                    {isRunning ? (
                        <>
                            <LoaderCircle className="size-4 animate-spin" />
                            <Square className="size-3.5 fill-current" />
                            <span>停止</span>
                        </>
                    ) : (
                        <>
                            <Play className="size-4" />
                            <span>开始生成</span>
                        </>
                    )}
                </span>
            </Button>

            <CanvasDialog title="组装提示词" description="@ 引用已连接资产，发送前按当前连接重新编号" open={composerOpen} width={760} onClose={() => setComposerOpen(false)}>
                <div data-canvas-no-zoom className="pt-2" onWheelCapture={(event) => event.stopPropagation()}>
                    <CanvasNodeReferenceBar nodeId={node.id} scope={ctx.scope} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} />
                    <CanvasPromptChipInput
                        value={prompt}
                        references={mentionReferences}
                        onChange={updatePrompt}
                        className="thin-scrollbar h-[52dvh] min-h-80 w-full cursor-text overflow-y-auto rounded-xl border p-4 text-[15px] leading-6 outline-none"
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text }}
                        placeholder="输入提示词，按 @ 引用连接的图片、文本或组"
                    />
                </div>
            </CanvasDialog>
        </div>
    );
}

function InputChip({ label, value, style }: { label: string; value: string; style: CSSProperties }) {
    return (
        <div className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px]" style={style}>
            <span>{label}</span>
            <span className="font-medium">{value}</span>
        </div>
    );
}

function getInputSummary(inputs: NodeGenerationInput[]) {
    const resources = [...new Map(inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).map((input) => [input.nodeId, input])).values()];
    return {
        textCount: resources.filter((input) => input.type === "text").length,
        imageCount: resources.filter((input) => input.type === "image").length,
        videoCount: resources.filter((input) => input.type === "video").length,
        audioCount: resources.filter((input) => input.type === "audio").length,
    };
}

function buildNodeConfig(globalConfig: AiConfig, node: ReadonlyCanvasNode, mode: CanvasGenerationMode): AiConfig {
    return {
        ...globalConfig,
        model: resolveModelForCapability(globalConfig, node.metadata?.model, mode),
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || (mode === "video" ? globalConfig.videoSize : globalConfig.size) || defaultConfig.size,
        videoSize: node.metadata?.size || globalConfig.videoSize || defaultConfig.videoSize,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSize") return { size: value };
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    return { audioInstructions: value };
}
