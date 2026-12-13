import type { ModelCapability } from "@infinite-canvas/shared/models";

export type ChannelPreset = {
    id: string;
    name: string;
    capability: ModelCapability;
    baseUrl: string;
    /** 手动添加模型时提示应填的模型名（只给需要填模型 ID 的渠道）。 */
    modelHint?: string;
};

/** 按服务地址找到对应的常用渠道预设（服务地址完全一致才算）。 */
export function channelPresetForBaseUrl(baseUrl: string) {
    const normalized = baseUrl.replace(/\/+$/, "").toLowerCase();
    return channelPresets.find((preset) => preset.baseUrl.toLowerCase() === normalized);
}

export const channelPresetCapabilityLabels: Record<ModelCapability, string> = {
    audio: "音频",
    video: "视频",
    image: "图片",
    text: "文字",
};

export const channelPresets: ChannelPreset[] = [
    { id: "minimax-voice", name: "MiniMax 语音", capability: "audio", baseUrl: "https://api.minimax.cn" },
    { id: "minimax-video", name: "海螺 MiniMax 视频", capability: "video", baseUrl: "https://api.minimax.cn" },
    { id: "seedance-video", name: "Seedance 视频", capability: "video", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", modelHint: "模型 ID 如 doubao-seedance-2-5-260628（Seedance 2.5），2.0 系列为 doubao-seedance-2-0-260128" },
    { id: "kling-video", name: "可灵 Kling 视频", capability: "video", baseUrl: "https://api-beijing.klingai.com" },
    { id: "vidu-video", name: "Vidu 视频", capability: "video", baseUrl: "https://api.vidu.cn" },
    { id: "wan-video", name: "万相 Wan 视频", capability: "video", baseUrl: "https://dashscope.aliyuncs.com" },
    { id: "happywan-video", name: "HappyWan 视频", capability: "video", baseUrl: "https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com", modelHint: "先把服务地址里的 {WorkspaceId} 换成你百炼业务空间的 ID，地域与 API Key 须同地域（默认北京 cn-beijing）；模型 ID 填 happywan（标准版）或 happywan-prime（优速版）" },
    { id: "minimax-image", name: "MiniMax 图片", capability: "image", baseUrl: "https://api.minimax.cn/v1" },
    { id: "seedream-image", name: "Seedream 图片", capability: "image", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" },
    { id: "wan-image", name: "万相 Wan 图片", capability: "image", baseUrl: "https://dashscope.aliyuncs.com" },
    { id: "flux-image", name: "Flux 图片", capability: "image", baseUrl: "https://api.bfl.ai" },
    { id: "gpt-image", name: "GPT 生图", capability: "image", baseUrl: "https://api.openai.com/v1" },
    { id: "nano-banana", name: "Nano Banana", capability: "image", baseUrl: "https://generativelanguage.googleapis.com" },
    { id: "siliconflow-image", name: "硅基流动 SiliconFlow", capability: "image", baseUrl: "https://api.siliconflow.cn/v1" },
    { id: "deepseek", name: "DeepSeek", capability: "text", baseUrl: "https://api.deepseek.com" },
    { id: "qwen", name: "通义千问 Qwen", capability: "text", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
    { id: "doubao", name: "豆包 Doubao", capability: "text", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" },
    { id: "glm", name: "智谱 GLM", capability: "text", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
    { id: "kimi", name: "月之暗面 Kimi", capability: "text", baseUrl: "https://api.moonshot.cn/v1" },
    { id: "minimax-text", name: "MiniMax 文字", capability: "text", baseUrl: "https://api.minimax.cn/v1" },
    { id: "openai", name: "OpenAI GPT", capability: "text", baseUrl: "https://api.openai.com/v1" },
    { id: "gemini", name: "Google Gemini", capability: "text", baseUrl: "https://generativelanguage.googleapis.com" },
    { id: "openrouter", name: "OpenRouter", capability: "text", baseUrl: "https://openrouter.ai/api/v1" },
    { id: "grok", name: "xAI Grok", capability: "text", baseUrl: "https://api.x.ai/v1" },
];
