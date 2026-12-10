import { useEffect, useState, useSyncExternalStore } from "react";
import { Image as ImageIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { getImagePreviewRevision, loadImagePreview, previewUrlFor, subscribeImagePreviews } from "@workbench/services/image-storage";
import type { ReferenceImage } from "@workbench/types/image";
import type { NodeImageInput } from "./canvas-node-generation";

// Radix SelectItem 不接受空字符串 value，未选择用哨兵值表示。
const NONE = "__none__";

export type FrameSlotPatch = { firstFrameNodeId?: string; lastFrameNodeId?: string; videoMode?: string };

/**
 * 视频首尾帧选择：从已连接的图片参考里指定第一帧、最后一帧。
 * 只在首尾帧模式下使用；选定后按第一帧、最后一帧的顺序提交给视频模型。
 */
export function CanvasFrameSlots({ images, firstFrameNodeId, lastFrameNodeId, onChange, theme }: {
    images: NodeImageInput[];
    firstFrameNodeId?: string;
    lastFrameNodeId?: string;
    onChange: (patch: FrameSlotPatch) => void;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
}) {
    const pickFirst = (value: string) => {
        if (value === NONE) { onChange({ firstFrameNodeId: undefined }); return; }
        onChange({ firstFrameNodeId: value, lastFrameNodeId: value === lastFrameNodeId ? undefined : lastFrameNodeId, videoMode: "frames" });
    };
    const pickLast = (value: string) => {
        if (value === NONE) { onChange({ lastFrameNodeId: undefined }); return; }
        onChange({ lastFrameNodeId: value, firstFrameNodeId: value === firstFrameNodeId ? undefined : firstFrameNodeId, videoMode: "frames" });
    };
    // 已断开连接的帧按未选择处理，生成时也不会提交。
    const effectiveFirst = images.some((image) => image.nodeId === firstFrameNodeId) ? firstFrameNodeId : undefined;
    const effectiveLast = images.some((image) => image.nodeId === lastFrameNodeId) ? lastFrameNodeId : undefined;
    if (!images.length) {
        return (
            <div className="mb-2">
                <div className="mb-1.5 text-[11px] font-medium" style={{ color: theme.node.muted }}>首尾帧</div>
                <p className="text-xs leading-5" style={{ color: theme.node.muted }}>先连接图片节点作为参考，再指定第一帧、最后一帧。</p>
            </div>
        );
    }
    return (
        <div className="mb-2" onMouseDown={(event) => event.stopPropagation()}>
            <div className="mb-1.5 text-[11px] font-medium" style={{ color: theme.node.muted }}>首尾帧</div>
            <div className="flex flex-col gap-1.5">
                <FrameSlot label="第一帧" value={effectiveFirst} images={images} onPick={pickFirst} theme={theme} />
                <FrameSlot label="最后一帧" value={effectiveLast} images={images} onPick={pickLast} theme={theme} />
            </div>
            <p className="mt-1.5 text-[11px] leading-4" style={{ color: theme.node.muted }}>
                “首尾帧模式”只是参数标注：不同模型对首尾帧的支持不同，有的会把两张图当普通参考图；连续镜头靠尾帧续接（截取上一段的尾帧，当下一段的首帧）。
            </p>
        </div>
    );
}

function FrameSlot({ label, value, images, onPick, theme }: {
    label: string;
    value?: string;
    images: NodeImageInput[];
    onPick: (value: string) => void;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
}) {
    const selected = value ? images.find((image) => image.nodeId === value) : undefined;
    return (
        <div className="flex items-center gap-2">
            <span className="w-12 shrink-0 text-xs" style={{ color: theme.node.muted }}>{label}</span>
            <Select value={value || NONE} onValueChange={onPick}>
                <SelectTrigger className="h-8 min-w-0 flex-1 !rounded-lg !border !px-2 !text-xs" style={{ borderColor: theme.node.stroke, background: theme.node.fill, color: theme.node.text }}>
                    {selected ? <span className="flex min-w-0 items-center gap-1.5"><FrameThumb image={selected.image} /><span className="min-w-0 truncate">{selected.title}</span></span> : <SelectValue placeholder="选择图片" />}
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value={NONE}>未选择</SelectItem>
                    {images.map(({ nodeId, title, image }) => (
                        <SelectItem key={nodeId} value={nodeId}>
                            <span className="flex items-center gap-1.5"><FrameThumb image={image} /><span className="truncate">{title}</span></span>
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}

function FrameThumb({ image }: { image: ReferenceImage }) {
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const [failed, setFailed] = useState(false);
    const url = image.storageKey ? previewUrlFor(image.storageKey) : image.dataUrl;
    useEffect(() => { if (image.storageKey) void loadImagePreview(image.storageKey); }, [image.storageKey]);
    if (!url || failed) return <ImageIcon className="size-4 shrink-0 opacity-60" />;
    return <img src={url} alt="" onError={() => setFailed(true)} className="size-5 shrink-0 rounded object-cover" />;
}
