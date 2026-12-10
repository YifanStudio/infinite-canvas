import type { CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { StoredOutputAudio, StoredOutputImage, StoredOutputVideo } from "@infinite-canvas/shared/sync-records";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { notifyCreateSessionsChanged } from "@workbench/lib/create-sessions-events";
import { buildAudioLog, buildImageLog, buildVideoLog, serializeLog, type AudioLog, type ImageLog, type VideoLog } from "@workbench/services/create/logs";
import type { UploadedFile } from "@workbench/services/file-storage";
import { submittingRecords, updateGenerationRecord } from "@workbench/services/generation-records";
import { storage } from "@workbench/services/storage/runtime";
import type { AiConfig } from "@workbench/stores/use-config-store";
import type { ReferenceImage } from "@workbench/types/image";

/**
 * 画布节点某次生成的记录引用，存在节点 metadata.generationRecord 里，供重试复用同一条记录。
 * 记录本身只做历史镜像：实时任务绑定仍在节点 metadata.tasks / webVideoTask 里，创作页的断点续跑不依赖它。
 */
export type CanvasRecordRef = NonNullable<CanvasNodeMetadata["generationRecord"]>;

type PreparedImageLike = { url?: string; storageKey?: string; width: number; height: number; bytes: number; mimeType: string };

export function storedImageFromPrepared(id: string, image: PreparedImageLike, startedAt: number): StoredOutputImage {
    const durationMs = Math.max(0, performance.now() - startedAt);
    return image.storageKey
        ? { id, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType, durationMs }
        : { id, dataUrl: image.url, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType, durationMs };
}

export function storedVideoFromFile(id: string, file: UploadedFile, durationMs: number): StoredOutputVideo {
    return file.storageKey
        ? { id, storageKey: file.storageKey, width: file.width || 1280, height: file.height || 720, bytes: file.bytes, mimeType: file.mimeType, durationMs }
        : { id, url: file.url, width: file.width || 1280, height: file.height || 720, bytes: file.bytes, mimeType: file.mimeType, durationMs };
}

export function storedAudioFromFile(id: string, file: UploadedFile, durationMs: number): StoredOutputAudio {
    return file.storageKey
        ? { id, storageKey: file.storageKey, width: 0, height: 0, bytes: file.bytes, mimeType: file.mimeType, durationMs }
        : { id, url: file.url, width: 0, height: 0, bytes: file.bytes, mimeType: file.mimeType, durationMs };
}

export function canvasRecordRefOf(node: { metadata?: { generationRecord?: CanvasRecordRef } }): CanvasRecordRef | null {
    return node.metadata?.generationRecord ?? null;
}

async function persistCanvasRecord<T extends ImageLog | VideoLog | AudioLog>(kind: "image" | "video" | "audio", log: T): Promise<{ log: T; ref: CanvasRecordRef } | null> {
    try {
        const store = kind === "image" ? storage.imageRecords : kind === "video" ? storage.videoRecords : storage.audioRecords;
        await store.setItem(log.id, serializeLog(log));
    } catch (error) {
        // 记录写不进去时生成继续跑（节点本身才是生成结果的载体），只记一条日志。
        console.error("[canvas] save generation record", error);
        return null;
    }
    submittingRecords.add(log.id);
    notifyCreateSessionsChanged();
    return { log, ref: { kind, id: log.id, generationId: log.generationId, createdAt: log.createdAt } };
}

export function startCanvasImageRecord(input: { prompt: string; model: string; config: AiConfig; references: ReferenceImage[]; sessionId: string; slotIds: string[] }): Promise<{ log: ImageLog; ref: CanvasRecordRef } | null> {
    const log = buildImageLog(input.prompt, input.model, input.config, input.references, input.sessionId, input.slotIds.length);
    log.slots = input.slotIds.map((id) => ({ id }));
    return persistCanvasRecord("image", log);
}

export function startCanvasVideoRecord(input: { prompt: string; model: string; config: AiConfig; references: ReferenceImage[]; sessionId: string }): Promise<{ log: VideoLog; ref: CanvasRecordRef } | null> {
    return persistCanvasRecord("video", buildVideoLog(input.prompt, input.model, input.config, input.references, input.sessionId));
}

export function startCanvasAudioRecord(input: { prompt: string; model: string; config: AiConfig; sessionId: string }): Promise<{ log: AudioLog; ref: CanvasRecordRef } | null> {
    return persistCanvasRecord("audio", buildAudioLog(input.prompt, input.model, input.config, input.sessionId));
}

function applyCanvasImageOutcome(log: ImageLog, slotId: string, outcome: { image: StoredOutputImage } | { error: string }, durationMs: number): ImageLog {
    // 槽位对不上（例如重试用了新 id）时不动这条记录，避免把图片记到不存在的槽位上。
    if (!log.slots.some((slot) => slot.id === slotId)) return log;
    const slots = log.slots.map((slot) => slot.id === slotId ? ("error" in outcome ? { ...slot, error: outcome.error } : { id: slot.id }) : slot);
    const images = "image" in outcome
        ? [...log.images.filter((image) => image.id !== slotId), outcome.image]
        : log.images.filter((image) => image.id !== slotId);
    const successCount = images.length, failCount = slots.filter((slot) => slot.error).length;
    return {
        ...log, slots, images, successCount, failCount, durationMs: Math.max(log.durationMs, durationMs),
        status: successCount + failCount < slots.length ? "pending" : successCount ? "success" : "failed",
    };
}

/** 单个图片槽位出结果（成功或失败）后更新记录，整条记录的状态由各槽位汇总得出。 */
export function finishCanvasImageSlot(ref: CanvasRecordRef, slotId: string, outcome: { image: StoredOutputImage } | { error: string }, durationMs: number) {
    return updateGenerationRecord<ImageLog>("image", ref.id, ref.generationId, (row) => applyCanvasImageOutcome(row, slotId, outcome, durationMs));
}

export function finishCanvasVideoRecord(ref: CanvasRecordRef, outcome: { video: StoredOutputVideo } | { error: string }, durationMs: number) {
    return updateGenerationRecord<VideoLog>("video", ref.id, ref.generationId, (row) => "video" in outcome
        ? { ...row, status: "success", video: outcome.video, durationMs }
        : { ...row, status: "failed", error: outcome.error, durationMs });
}

export function finishCanvasAudioRecord(ref: CanvasRecordRef, outcome: { audio: StoredOutputAudio } | { error: string }, durationMs: number) {
    return updateGenerationRecord<AudioLog>("audio", ref.id, ref.generationId, (row) => "audio" in outcome
        ? { ...row, status: "success", audio: outcome.audio, durationMs }
        : { ...row, status: "failed", error: outcome.error, durationMs });
}

/** 重试复用同一条记录：回到生成中。图片只清指定槽位，其余槽位已出的结果保留。 */
export function resetCanvasRecord(ref: CanvasRecordRef, slotId?: string) {
    submittingRecords.add(ref.id);
    if (ref.kind === "image") {
        return updateGenerationRecord<ImageLog>("image", ref.id, ref.generationId, (row) => ({
            ...row, status: "pending",
            slots: slotId ? row.slots.map((slot) => slot.id === slotId ? { id: slot.id } : slot) : row.slots.map((slot) => ({ id: slot.id })),
            images: slotId ? row.images.filter((image) => image.id !== slotId) : [],
            successCount: slotId ? row.images.filter((image) => image.id !== slotId).length : 0,
            failCount: slotId ? row.slots.filter((slot) => slot.id !== slotId && slot.error).length : 0,
        }));
    }
    if (ref.kind === "video") {
        return updateGenerationRecord<VideoLog>("video", ref.id, ref.generationId, (row) => ({ ...row, status: "pending", durationMs: 0, error: undefined, video: undefined }));
    }
    return updateGenerationRecord<AudioLog>("audio", ref.id, ref.generationId, (row) => ({ ...row, status: "pending", durationMs: 0, error: undefined, audio: undefined }));
}

export function endCanvasRecordSubmission(ref: CanvasRecordRef) {
    submittingRecords.delete(ref.id);
}

/** 生成失败（非取消）时把视频/音频记录标为失败。图片按槽位单独结算，不走这里。 */
export function failCanvasRecord(ref: CanvasRecordRef, error: unknown) {
    if (ref.kind === "image") return;
    const message = error instanceof ModelExecutionError ? error.message : getPluginErrorMessage(error);
    const durationMs = Date.now() - ref.createdAt;
    void (ref.kind === "video" ? finishCanvasVideoRecord(ref, { error: message }, durationMs) : finishCanvasAudioRecord(ref, { error: message }, durationMs));
}
