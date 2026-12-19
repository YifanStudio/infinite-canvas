// EverScript 对话队列自动带起：本地服务启动时以子进程拉起
// plugins/everscript/bridge/queue_server.mjs（监听 127.0.0.1:18741 与
// Tailscale 私有网地址），服务关闭时一并结束，不用再手动开终端窗口。
// - EVERSCRIPT_QUEUE=0 可禁用，默认开启；
// - 18741 已被占用（手动开的旧队列等）时跳过带起，服务照常启动，
//   不杀别人的进程；
// - 队列子进程崩了只记日志，不拖垮 Everboard 服务；
// - 找不到脚本（如打包版不在仓库里运行）时跳过并记日志。
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "../utils/logger.js";

const QUEUE_PORT = 18741;

function queueScript(): string | null {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
        // 仓库内源码运行：packages/server/src/server → 仓库根
        path.resolve(here, "../../../../plugins/everscript/bridge/queue_server.mjs"),
        path.resolve(here, "../../../plugins/everscript/bridge/queue_server.mjs"),
        path.resolve(process.cwd(), "plugins/everscript/bridge/queue_server.mjs"),
    ];
    return candidates.find((p) => existsSync(p)) ?? null;
}

function portInUse(): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = connect({ host: "127.0.0.1", port: QUEUE_PORT });
        const done = (value: boolean) => { socket.destroy(); resolve(value); };
        socket.setTimeout(500, () => done(false));
        socket.once("connect", () => done(true));
        socket.once("error", () => done(false));
    });
}

export async function startEverscriptQueue(): Promise<{ close: () => Promise<void> }> {
    const noop = { close: async () => {} };
    if (process.env.EVERSCRIPT_QUEUE === "0") {
        logger.info("EverScript 对话队列：EVERSCRIPT_QUEUE=0，跳过自动带起");
        return noop;
    }
    const script = queueScript();
    if (!script) {
        logger.warn("EverScript 对话队列：找不到 plugins/everscript/bridge/queue_server.mjs，跳过自动带起（剧本台对话栏将离线）");
        return noop;
    }
    if (await portInUse()) {
        logger.info(`EverScript 对话队列：127.0.0.1:${QUEUE_PORT} 已有队列在运行，跳过带起`);
        return noop;
    }
    let child: ChildProcess | undefined;
    let closing = false;
    try {
        child = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
        logger.error("EverScript 对话队列：带起失败，服务照常运行", { error });
        return noop;
    }
    const forward = (chunk: Buffer) => {
        for (const line of chunk.toString("utf8").split(/\r?\n/)) if (line.trim()) logger.info(`EverScript 对话队列：${line.trim()}`);
    };
    child.stdout?.on("data", forward);
    child.stderr?.on("data", forward);
    child.once("error", (error) => logger.error("EverScript 对话队列：子进程出错，服务照常运行", { error }));
    child.once("exit", (code, signal) => {
        if (!closing) logger.warn(`EverScript 对话队列：子进程已退出（code=${code ?? "-"} signal=${signal ?? "-"}），剧本台对话栏将离线，Everboard 服务不受影响`);
    });
    // 父进程异常退出时兜底杀子进程，不留孤儿占端口。
    const killSync = () => { try { child?.kill(); } catch { /* 已退出 */ } };
    process.once("exit", killSync);
    logger.info(`EverScript 对话队列：已随服务带起（${script}）`);
    return {
        close: async () => {
            closing = true;
            process.off("exit", killSync);
            if (!child || child.exitCode !== null || child.signalCode !== null) return;
            await new Promise<void>((resolve) => {
                const timer = setTimeout(() => { try { child?.kill("SIGKILL"); } catch { /* 已退出 */ } resolve(); }, 3000);
                child!.once("exit", () => { clearTimeout(timer); resolve(); });
                child!.kill();
            });
        },
    };
}
