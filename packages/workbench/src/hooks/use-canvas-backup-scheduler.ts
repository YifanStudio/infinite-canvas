import { useEffect } from "react";

import { isCanvasBackupDue, readCanvasBackupState, runCanvasBackup } from "@workbench/services/canvas-backup";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";

const CHECK_INTERVAL_MS = 60_000;

/** 每天检查一次：画布尚未在当天备份时自动备份，保留最近 3 份。 */
export function useCanvasBackupScheduler() {
    useEffect(() => {
        let running = false;
        const tick = async () => {
            if (running) return;
            running = true;
            try {
                const state = await readCanvasBackupState();
                if (!isCanvasBackupDue(state)) return;
                if (!useCanvasStore.getState().hydrated) return;
                await runCanvasBackup();
            } catch (error) {
                console.error("自动备份画布失败", error);
            } finally {
                running = false;
            }
        };
        void tick();
        const timer = window.setInterval(() => void tick(), CHECK_INTERVAL_MS);
        return () => window.clearInterval(timer);
    }, []);
}
