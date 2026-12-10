import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { readMediaBlob } from "@workbench/services/file-storage";
import { CanvasDialog } from "./canvas-dialog";

const DOUYIN_DOMAINS = ["douyin.com", "iesdouyin.com"];

function isDouyinShareLink(url: URL) {
    const host = url.hostname.toLowerCase();
    return DOUYIN_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** 扩展名 → MIME，只接受画布导入命令能处理的图片、视频、音频格式。 */
const EXTENSION_MIME: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    avif: "image/avif",
    bmp: "image/bmp",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    mkv: "video/x-matroska",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    m4a: "audio/mp4",
    aac: "audio/aac",
};

const KIND_LABEL: Record<string, string> = { image: "图片", video: "视频", audio: "音频" };

function mediaKind(mime: string) {
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return "audio";
    return null;
}

/** 服务器声明的 MIME 优先，拿不到时按链接扩展名推断，都没有则不支持。 */
function resolveMime(url: URL, blobType: string): string | null {
    const allowed = new Set(Object.values(EXTENSION_MIME));
    const declared = blobType.toLowerCase();
    if (allowed.has(declared)) return declared;
    const ext = url.pathname.split(".").pop()?.toLowerCase() ?? "";
    return EXTENSION_MIME[ext] ?? null;
}

function fileNameFromUrl(url: URL, mime: string): string {
    const kind = mediaKind(mime) ?? "image";
    const fallbackExt = { "image/jpeg": "jpg", "video/quicktime": "mov", "video/x-matroska": "mkv", "audio/x-wav": "wav" }[mime] ?? mime.split("/")[1];
    const base = decodeURIComponent(url.pathname.split("/").pop() ?? "").trim();
    if (base.includes(".") && EXTENSION_MIME[base.split(".").pop()!.toLowerCase()]) return base.slice(0, 80);
    return `链接${KIND_LABEL[kind]}.${fallbackExt}`;
}

export function LinkImportDialog({ open, onClose, onImport }: {
    open: boolean;
    onClose: () => void;
    /** 把下载好的文件导入画布；失败时抛出错误，由弹窗内联展示。 */
    onImport: (file: File) => Promise<void>;
}) {
    const [link, setLink] = useState("");
    const [error, setError] = useState<string>();
    const [douyin, setDouyin] = useState(false);
    const [importing, setImporting] = useState(false);
    const controllerRef = useRef<AbortController | null>(null);

    useEffect(() => {
        if (!open) return;
        setLink("");
        setError(undefined);
        setDouyin(false);
        setImporting(false);
        return () => {
            controllerRef.current?.abort();
            controllerRef.current = null;
        };
    }, [open]);

    const importLink = async () => {
        const text = link.trim();
        if (!text) {
            setError("请先粘贴一个链接。");
            return;
        }
        let url: URL;
        try {
            url = new URL(text);
        } catch {
            setError("链接格式不正确，请粘贴完整的 http(s) 链接。");
            return;
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            setError("只支持 http(s) 链接。");
            return;
        }
        // 抖音分享链接是分享页不是媒体文件，不直接下载；解析需要抖音开放平台连接，目前尚未配置。
        if (isDouyinShareLink(url)) {
            setDouyin(true);
            setError(undefined);
            return;
        }
        setDouyin(false);
        setError(undefined);
        setImporting(true);
        const controller = new AbortController();
        controllerRef.current = controller;
        try {
            const blob = await readMediaBlob(undefined, url.href, { signal: controller.signal });
            const mime = resolveMime(url, blob.type);
            if (!mime) throw new Error("LINK_NOT_MEDIA");
            const file = new File([blob], fileNameFromUrl(url, mime), { type: mime });
            await onImport(file);
            onClose();
        } catch (error) {
            if (controller.signal.aborted) return;
            if (error instanceof Error && error.message === "LINK_NOT_MEDIA") {
                setError("该链接不是可直接导入的图片、视频或音频文件。");
            } else if (error instanceof Error && error.name === "TypeError") {
                setError("暂时无法下载该链接，请确认链接可直接访问，或在设置中开启本地代理后重试。");
            } else {
                setError(getPluginErrorMessage(error));
            }
            console.error("[canvas] link import", url.href, error);
        } finally {
            if (controllerRef.current === controller) controllerRef.current = null;
            setImporting(false);
        }
    };

    return (
        <CanvasDialog title="导入链接" open={open} width={520} top onClose={onClose}>
            <div className="flex flex-col gap-3">
                <Input
                    value={link}
                    onChange={(event) => {
                        setLink(event.target.value);
                        setDouyin(false);
                        setError(undefined);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && !importing) void importLink();
                    }}
                    placeholder="粘贴图片、视频或音频链接，如 https://…/example.mp4"
                    autoFocus
                    disabled={importing}
                />
                <p className="text-xs opacity-60">请只导入你有权使用的素材。</p>
                {douyin ? (
                    <div className="rounded-lg bg-muted p-3 text-sm">
                        <p className="font-medium">需要配置抖音开放平台连接</p>
                        <p className="mt-1 opacity-70">解析抖音分享链接需要你自己的抖音开放平台应用凭据，目前尚未配置。直接媒体文件链接现在就能导入。</p>
                    </div>
                ) : null}
                {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
                <footer className="flex justify-end gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={importing} onClick={onClose}>取消</Button>
                    <Button type="button" size="sm" disabled={importing || douyin || !link.trim()} aria-busy={importing} onClick={() => void importLink()}>
                        {importing && <LoaderCircle className="size-4 animate-spin" />}导入
                    </Button>
                </footer>
            </div>
        </CanvasDialog>
    );
}
