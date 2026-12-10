import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { readGenerationRecords } from "@workbench/services/generation-records";
import type { AudioLog, CreateKind, CreateLog, ImageLog, VideoLog } from "@workbench/services/create/logs";

const KIND_LABEL: Record<CreateKind, string> = { image: "生图", video: "视频", audio: "音频" };
const STATUS_LABEL: Record<CreateLog["status"], string> = { pending: "生成中", success: "已完成", failed: "生成失败", interrupted: "已中断" };

/**
 * 画布内的生成记录：读创作页同一份生成记录（生图/视频/音频），不伪造记录。
 * 画布节点直接生成的记录暂未写入这份存储，这里只显示已有的创作记录。
 */
export function CanvasGenerationRecords({ open, onUsePrompt }: { open: boolean; onUsePrompt: (prompt: string, kind: CreateKind) => void }) {
    const [logs, setLogs] = useState<CreateLog[]>([]);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        setFailed(false);
        void Promise.all([
            readGenerationRecords<ImageLog>("image", controller.signal),
            readGenerationRecords<VideoLog>("video", controller.signal),
            readGenerationRecords<AudioLog>("audio", controller.signal),
        ]).then(([images, videos, audios]) => {
            if (controller.signal.aborted) return;
            const merged: CreateLog[] = [
                ...images.map((log) => ({ ...log, kind: "image" as const })),
                ...videos.map((log) => ({ ...log, kind: "video" as const })),
                ...audios.map((log) => ({ ...log, kind: "audio" as const })),
            ];
            setLogs(merged.sort((a, b) => b.createdAt - a.createdAt));
        }).catch((error) => {
            if (!controller.signal.aborted) { console.error("[canvas] read generation records", error); setFailed(true); }
        });
        return () => controller.abort();
    }, [open]);

    if (failed) return <p className="py-10 text-center text-sm text-muted-foreground">暂时无法读取生成记录。</p>;
    if (!logs.length) return <div className="flex min-h-48 items-center justify-center rounded-lg border border-dashed text-center text-sm text-muted-foreground">暂无生成记录</div>;
    return (
        <div className="space-y-3">
            {logs.map((log) => (
                <div key={log.id} className="rounded-lg border p-3">
                    <div className="flex items-center gap-2 text-sm">
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium">{KIND_LABEL[log.kind]}</span>
                        <span className="min-w-0 flex-1 truncate font-medium">{log.title || "未命名"}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{STATUS_LABEL[log.status]}</span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-sm leading-5 text-muted-foreground">{log.prompt || "无提示词"}</p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">{log.time}</span>
                        <Button type="button" variant="outline" size="xs" disabled={!log.prompt} onClick={() => onUsePrompt(log.prompt, log.kind)}>用这个提示词</Button>
                    </div>
                </div>
            ))}
        </div>
    );
}
