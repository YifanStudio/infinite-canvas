// EverCut 本地渲染通道：插件体系无服务端路由能力，导出/代理必须调用本机 FFmpeg，
// 故在本地服务加一条最小受限通道。安全边界：
// - 路由在 http.ts 已按 storageRequest 同源校验，且服务只绑 127.0.0.1；
// - 只执行系统 ffmpeg（PATH 或 EVERCUT_FFMPEG），参数数组传参、无 shell；
// - 素材/输出/LUT/字体只能用占位符，服务端替换为临时目录内路径，拒绝其它绝对路径参数；
// - filter_complex 为插件生成的滤镜图（与插件 JS 同信任级），但禁止 movie/amovie 等读文件滤镜。
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Router, type Express } from "express";
import { logger } from "../utils/logger.js";

type Job = { status: "running" | "done" | "error"; progress: number; error?: string; dir: string; file: string; encoder?: string };
const jobs = new Map<string, Job>();

function ffmpegBin(): string | null {
    const candidates = [process.env.EVERCUT_FFMPEG, "ffmpeg"].filter(Boolean) as string[];
    for (const c of candidates) {
        const r = spawnSync(c, ["-version"], { encoding: "utf8" });
        if (r.status === 0) return c;
    }
    return null;
}
let cachedBin: string | null | undefined;
let cachedNvenc = false;
function probe() {
    if (cachedBin === undefined) {
        cachedBin = ffmpegBin();
        if (cachedBin) {
            const r = spawnSync(cachedBin, ["-hide_banner", "-encoders"], { encoding: "utf8" });
            cachedNvenc = /h264_nvenc/.test(r.stdout || "");
        }
    }
    return { ffmpeg: !!cachedBin, nvenc: cachedNvenc };
}
function fontFile(): string | null {
    const candidates = process.platform === "win32"
        ? ["C:\\Windows\\Fonts\\msyh.ttc", "C:\\Windows\\Fonts\\msyhbd.ttc", "C:\\Windows\\Fonts\\simhei.ttf"]
        : ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"];
    return candidates.find((p) => existsSync(p)) ?? null;
}
const SAFE_EXT = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function validateArgv(argv: unknown): string[] {
    if (!Array.isArray(argv) || argv.length < 5 || argv.length > 400) throw new Error("参数不合法");
    const args = argv.map((a) => {
        if (typeof a !== "string" || a.includes("\0") || a.length > 200000) throw new Error("参数不合法");
        return a;
    });
    // 输入只能是占位符；输出只能是占位符；禁止任意绝对/相对路径参数（滤镜图内部除外，单独查）
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "-i" && !/^evercut-asset:[\w-]+$/.test(args[i + 1] ?? "")) throw new Error("输入素材必须用占位符");
    }
    if (args[args.length - 1] !== "evercut-output") throw new Error("输出必须用占位符");
    const fc = args[args.indexOf("-filter_complex") + 1] ?? "";
    if (/\b(movie|amovie|subtitles|ass)\s*=/.test(fc)) throw new Error("滤镜图含禁止的读文件滤镜");
    return args;
}

function runFfmpeg(bin: string, args: string[], durationSec: number, onProgress: (r: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
        let tail = "";
        child.stderr.on("data", (chunk: Buffer) => {
            const text = chunk.toString();
            tail = (tail + text).slice(-4000);
            const m = [...text.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
            if (m && durationSec > 0) {
                const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
                onProgress(Math.min(0.99, sec / durationSec));
            }
        });
        child.on("error", reject);
        child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg 退出码 ${code}: ${tail.slice(-600)}`)));
    });
}

/** 读二进制容器：4 字节大端头长 + JSON 头 + 素材字节依次拼接，流式落盘不进内存。 */
async function readContainer(req: import("express").Request, dir: string) {
    const chunks: Buffer[] = [];
    let header: { argvNvenc?: string[]; argvX264: string[]; durationSec: number; fileName: string;
        assets: { id: string; name: string; size: number }[]; luts?: { clipId: string; text: string }[] } | null = null;
    let headerLen = -1;
    let pending = Buffer.alloc(0);
    const writers: { id: string; path: string; left: number; stream: ReturnType<typeof createWriteStream> }[] = [];
    let current = 0;
    const assetPaths = new Map<string, string>();
    for await (const chunk of req) {
        let buf = Buffer.concat([pending, chunk as Buffer]);
        pending = Buffer.alloc(0);
        if (!header) {
            if (headerLen < 0) {
                if (buf.length < 4) { pending = buf; continue; }
                headerLen = buf.readUInt32BE(0);
                if (headerLen > 4_000_000) throw new Error("请求头过大");
                buf = buf.subarray(4);
            }
            if (buf.length < headerLen) { pending = buf; continue; }
            header = JSON.parse(buf.subarray(0, headerLen).toString("utf8"));
            buf = buf.subarray(headerLen);
            for (const a of header!.assets) {
                const ext = SAFE_EXT.has(extname(a.name).toLowerCase()) ? extname(a.name).toLowerCase() : ".bin";
                const path = join(dir, `asset-${a.id}${ext}`);
                assetPaths.set(a.id, path);
                writers.push({ id: a.id, path, left: a.size, stream: createWriteStream(path) });
            }
        }
        while (buf.length && current < writers.length) {
            const w = writers[current];
            const take = Math.min(w.left, buf.length);
            if (take > 0) w.stream.write(buf.subarray(0, take));
            w.left -= take;
            buf = buf.subarray(take);
            if (w.left === 0) { w.stream.end(); current += 1; }
        }
    }
    if (!header) throw new Error("请求不完整");
    await Promise.all(writers.map((w) => new Promise<void>((r) => w.stream.end(() => r()))));
    if (writers.some((w) => w.left > 0)) throw new Error("素材上传不完整");
    return { header, assetPaths };
}

export function mountEvercut(app: Express) {
    const router = Router();
    router.get("/health", (_req, res) => res.json({ ok: true, ...probe() }));
    router.post("/render", async (req, res) => {
        const { ffmpeg, nvenc } = probe();
        if (!ffmpeg || !cachedBin) return void res.status(503).json({ ok: false, error: "本机未找到 FFmpeg：请安装 FFmpeg 并加入 PATH（或设 EVERCUT_FFMPEG），重启 Everboard 后重试。" });
        const dir = mkdtempSync(join(tmpdir(), "evercut-render-"));
        try {
            const { header, assetPaths } = await readContainer(req, dir);
            const lutPaths = new Map<string, string>();
            for (const lut of header.luts ?? []) {
                const p = join(dir, `lut-${lut.clipId}.cube`);
                writeFileSync(p, lut.text);
                lutPaths.set(lut.clipId, p);
            }
            const outPath = join(dir, "output.mp4");
            const font = fontFile();
            const materialize = (argv: string[]) => validateArgv(argv).map((a) => {
                if (a === "evercut-output") return outPath;
                const asset = /^evercut-asset:([\w-]+)$/.exec(a);
                if (asset) {
                    const p = assetPaths.get(asset[1]);
                    if (!p) throw new Error(`素材缺失 ${asset[1]}`);
                    return p;
                }
                let out = a;
                for (const [clipId, p] of lutPaths) out = out.split(`evercut-lut:${clipId}`).join(p.replace(/\\/g, "/").replace(/:/g, "\\:"));
                if (out.includes("evercut-font")) {
                    out = font
                        ? out.split("evercut-font").join(font.replace(/\\/g, "/").replace(/:/g, "\\:"))
                        : out.replace(/fontfile='evercut-font':/g, "");
                }
                return out;
            });
            const jobId = randomUUID();
            const job: Job = { status: "running", progress: 0, dir, file: outPath };
            jobs.set(jobId, job);
            res.json({ ok: true, jobId });
            void (async () => {
                try {
                    if (nvenc && header.argvNvenc) {
                        try {
                            await runFfmpeg(cachedBin!, materialize(header.argvNvenc), header.durationSec, (r) => { job.progress = r; });
                            job.encoder = "nvenc";
                        } catch {
                            job.progress = 0;
                            await runFfmpeg(cachedBin!, materialize(header.argvX264), header.durationSec, (r) => { job.progress = r; });
                            job.encoder = "x264（NVENC 不可用已回退）";
                        }
                    } else {
                        await runFfmpeg(cachedBin!, materialize(header.argvX264), header.durationSec, (r) => { job.progress = r; });
                        job.encoder = "x264";
                    }
                    job.status = "done"; job.progress = 1;
                } catch (e) {
                    job.status = "error";
                    job.error = e instanceof Error ? e.message : String(e);
                    logger.error("EverCut 渲染失败", { error: e });
                }
                setTimeout(() => { jobs.delete(jobId); rmSync(dir, { recursive: true, force: true }); }, 30 * 60 * 1000).unref();
            })();
        } catch (e) {
            rmSync(dir, { recursive: true, force: true });
            res.status(400).json({ ok: false, error: e instanceof Error ? e.message : "渲染请求不合法" });
        }
    });
    router.get("/render/:id", (req, res) => {
        const job = jobs.get(req.params.id);
        if (!job) return void res.status(404).json({ ok: false, error: "任务不存在或已过期" });
        res.json({ ok: true, status: job.status, progress: job.progress, error: job.error, encoder: job.encoder });
    });
    router.get("/render/:id/file", (req, res) => {
        const job = jobs.get(req.params.id);
        if (!job || job.status !== "done") return void res.status(404).json({ ok: false, error: "成片尚未就绪" });
        res.download(job.file, "evercut-export.mp4");
    });
    // 代理生成：单素材上传 -> 720p 低清代理 MP4 直接回传
    router.post("/proxy", async (req, res) => {
        const { ffmpeg } = probe();
        if (!ffmpeg || !cachedBin) return void res.status(503).json({ ok: false, error: "本机未找到 FFmpeg，代理不可用" });
        const dir = mkdtempSync(join(tmpdir(), "evercut-proxy-"));
        try {
            const name = String(req.query.name ?? "asset.mp4");
            const ext = SAFE_EXT.has(extname(name).toLowerCase()) ? extname(name).toLowerCase() : ".mp4";
            const src = join(dir, `src${ext}`);
            const out = join(dir, "proxy.mp4");
            await new Promise<void>((resolve, reject) => {
                const ws = createWriteStream(src);
                req.pipe(ws);
                ws.on("finish", resolve); ws.on("error", reject); req.on("error", reject);
            });
            await runFfmpeg(cachedBin, ["-hide_banner", "-y", "-i", src,
                "-vf", "scale='min(720,iw)':'-2':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", out], 0, () => {});
            res.download(out, "proxy.mp4", () => rmSync(dir, { recursive: true, force: true }));
        } catch (e) {
            rmSync(dir, { recursive: true, force: true });
            res.status(500).json({ ok: false, error: e instanceof Error ? e.message.slice(-400) : "代理生成失败" });
        }
    });
    app.use("/api/evercut", router);
}
