import { useState } from "react";
import { ChevronDown } from "lucide-react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { modelOptionLabel, selectableModelsByCapability, useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import type { ModelCapability } from "@infinite-canvas/shared/models";

type GenerationInterfaceKey = "agentGenerationVideo" | "agentGenerationImage" | "agentGenerationAudio" | "agentGenerationText";

/** Select 不接受空字符串选项，跟随画布用这个哨兵值表示，存入配置时再换回空字符串。 */
const FOLLOW_CANVAS = "__follow__";

const rows: { key: GenerationInterfaceKey; label: string; capability: ModelCapability }[] = [
    { key: "agentGenerationVideo", label: "视频", capability: "video" },
    { key: "agentGenerationImage", label: "图片", capability: "image" },
    { key: "agentGenerationAudio", label: "配音", capability: "audio" },
    { key: "agentGenerationText", label: "文字", capability: "text" },
];

/** Agent 发起生成时用的模型：默认跟随画布（用偏好设置里的默认模型），也可为每种任务单独指定。 */
export function AgentGenerationInterfaces() {
    const config = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [open, setOpen] = useState(false);
    return (
        <div className="shrink-0 border-b px-3 py-2" style={{ borderColor: theme.node.stroke }}>
            <button type="button" className="flex w-full items-center justify-between gap-2 text-left text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
                <span className="font-medium">生成接口</span>
                <span className="flex items-center gap-1 text-xs opacity-70">
                    <span>{interfaceSummary(config)}</span>
                    <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                </span>
            </button>
            {open && <div className="mt-2 flex flex-col gap-2">
                {rows.map(({ key, label, capability }) => (
                    <div key={key} className="flex items-center justify-between gap-2">
                        <label htmlFor={`agent-generation-${key}`} className="shrink-0 text-sm">{label}</label>
                        <Select value={config[key] || FOLLOW_CANVAS} onValueChange={(value) => updateConfig(key, value === FOLLOW_CANVAS ? "" : value)}>
                            <SelectTrigger id={`agent-generation-${key}`} className="h-8 w-56 max-w-[70%]" aria-label={`${label}生成接口`}>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end" data-canvas-shortcuts-ignore className="workbench-dialog">
                                <SelectItem value={FOLLOW_CANVAS}>跟随画布</SelectItem>
                                {selectableModelsByCapability(config, capability).map((model) => (
                                    <SelectItem key={model} value={model}>{modelOptionLabel(config, model)}</SelectItem>
                                ))}
                                {capability === "audio" ? <SelectItem value="local-tts">下载本机配音（需要桌面版）</SelectItem> : null}
                                {capability === "text" ? <SelectItem value="none">不选（Agent 自己写，画布不另外调用）</SelectItem> : null}
                            </SelectContent>
                        </Select>
                    </div>
                ))}
                <p className="text-xs opacity-70">跟随画布时使用偏好设置里的默认模型；单独指定后 Agent 发起的对应生成改用这里的模型。</p>
            </div>}
        </div>
    );
}

function interfaceSummary(config: AiConfig): string {
    const picked = [config.agentGenerationVideo, config.agentGenerationImage, config.agentGenerationAudio, config.agentGenerationText].filter(Boolean).length;
    return picked ? `已指定 ${picked} 项` : "全部跟随画布";
}
