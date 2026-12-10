import { saveAs } from "file-saver";

import { storage } from "@workbench/services/storage/runtime";
import { exportProjectArchive } from "@workbench/lib/canvas/work-archive";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";

/** 自动备份保留的份数；超出后删除最旧的。 */
export const CANVAS_BACKUP_KEEP = 3;

const STATE_KEY = "canvas-backup";

export type CanvasBackupCopy = { key: string; createdAt: string; size: number };
export type CanvasBackupState = { enabled: boolean; lastBackupAt: string | null; copies: CanvasBackupCopy[] };

const defaultState: CanvasBackupState = { enabled: true, lastBackupAt: null, copies: [] };

export async function readCanvasBackupState(): Promise<CanvasBackupState> {
    const raw = await storage.preferences.getItem<CanvasBackupState>(STATE_KEY);
    if (!raw || typeof raw !== "object") return { ...defaultState, copies: [] };
    return {
        enabled: raw.enabled !== false,
        lastBackupAt: typeof raw.lastBackupAt === "string" ? raw.lastBackupAt : null,
        copies: Array.isArray(raw.copies) ? raw.copies.filter((copy) => copy && typeof copy.key === "string") : [],
    };
}

async function saveState(next: CanvasBackupState) {
    await storage.preferences.setItem(STATE_KEY, next);
    return next;
}

export async function setCanvasBackupEnabled(enabled: boolean) {
    return saveState({ ...(await readCanvasBackupState()), enabled });
}

/** 每天最多备份一次：上次备份不是今天（本地日期）才到期。 */
export function isCanvasBackupDue(state: CanvasBackupState, now = new Date()) {
    if (!state.enabled) return false;
    if (!state.lastBackupAt) return true;
    return new Date(state.lastBackupAt).toDateString() !== now.toDateString();
}

function backupKey(now: Date) {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `backup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function createdAtFromKey(key: string) {
    const match = /^backup-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(key);
    if (!match) return new Date().toISOString();
    const [, year, month, day, hour, minute, second] = match;
    return new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)).toISOString();
}

let running = false;

/**
 * 把全部画布备份为一个压缩包（与手动导出画布相同的格式，只含画布数据，不含渠道密钥），
 * 保留最近 3 份。没有画布、画布尚未加载或正在备份时返回 null。
 */
export async function runCanvasBackup(signal = new AbortController().signal): Promise<{ key: string; size: number } | null> {
    if (running) return null;
    const { projects, hydrated } = useCanvasStore.getState();
    if (!hydrated || projects.length === 0) return null;
    running = true;
    try {
        signal.throwIfAborted();
        const zip = await exportProjectArchive(projects, signal);
        signal.throwIfAborted();
        const now = new Date();
        const key = backupKey(now);
        await storage.backups.setItem(key, zip);
        const keys: string[] = [];
        await storage.backups.iterate<Blob, void>((_, itemKey) => { keys.push(itemKey); });
        keys.sort();
        const kept = keys.slice(-CANVAS_BACKUP_KEEP);
        for (const old of keys.slice(0, -CANVAS_BACKUP_KEEP)) await storage.backups.removeItem(old);
        const state = await readCanvasBackupState();
        const known = new Map(state.copies.map((copy) => [copy.key, copy]));
        known.set(key, { key, createdAt: now.toISOString(), size: zip.size });
        const copies: CanvasBackupCopy[] = [];
        for (const itemKey of kept) {
            const copy = known.get(itemKey);
            if (copy) { copies.push(copy); continue; }
            const blob = await storage.backups.getItem<Blob>(itemKey);
            copies.push({ key: itemKey, createdAt: createdAtFromKey(itemKey), size: blob?.size ?? 0 });
        }
        await saveState({ ...state, lastBackupAt: now.toISOString(), copies });
        return { key, size: zip.size };
    } finally {
        running = false;
    }
}

/** 下载一份备份压缩包，可用画布导入恢复。 */
export async function downloadCanvasBackup(key: string) {
    const blob = await storage.backups.getItem<Blob>(key);
    if (!blob) throw new Error("备份不存在");
    saveAs(blob, `${key}.zip`);
}
