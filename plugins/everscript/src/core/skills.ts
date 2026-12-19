// 技能货架清单：以 ~/workspace/custom-skills/ 实际目录为准分组，名称/说明取各 SKILL.md。
// 选中技能随消息发送（带技能名与岗位说明）；导演类守点名制：点名哪套用哪套、同场只用一套。
export interface SkillItem { id: string; name: string; desc: string }
export interface SkillGroup { cat: string; note?: string; items: SkillItem[] }
export const SKILL_GROUPS: SkillGroup[] = [
    { cat: "编剧", items: [
        { id: "sw-premise-theme", name: "前提·主题·立意", desc: "前提、主题、戏核与一句话故事" },
        { id: "sw-story-structure", name: "故事结构", desc: "剧本结构与段落推进" },
        { id: "sw-series-engine-bible", name: "剧集引擎与圣经", desc: "从点子到可卖的剧集设计" },
        { id: "sw-series-structure", name: "剧集结构", desc: "单集与季的结构、冷开场" },
        { id: "sw-character-conflict", name: "人物与冲突", desc: "人物小传、对手与戏剧冲突" },
        { id: "sw-scene-craft", name: "场景与段落", desc: "场景设计、细节、悬念" },
        { id: "sw-dialogue", name: "对白", desc: "对白写作与潜台词" },
        { id: "dialogue-craft", name: "人物台词", desc: "中文台词标准：克制、真实、有潜台词" },
    ] },
    { cat: "导演", note: "点名制：点名哪套用哪套，同场只用一套", items: [
        { id: "k-director", name: "K导演顾问", desc: "K 体系：读戏、拆镜头、调度与验收，Seedance 转写" },
        { id: "b-director", name: "B导演顾问", desc: "B 体系：写实向场前诊断、调度、选镜与节奏" },
        { id: "ksr-director-plus", name: "导演顾问 KSR", desc: "K 体系分镜调度生成" },
        { id: "direct-realistic-cinema", name: "写实电影工作流", desc: "剧本分镜转中文分镜方案与视频提示词" },
        { id: "cinematic-shot-prompts", name: "电影镜头提示词", desc: "18 节结构写实镜头提示词模板" },
        { id: "reference_video_breakdown", name: "参考视频拆解", desc: "拆爆款视频的镜头与节奏" },
        { id: "check_generated_shots_before_presenting", name: "生成镜头验收", desc: "呈现前对照参考与锁定规格检查" },
    ] },
    { cat: "人物资产", items: [
        { id: "character-asset-creation", name: "人物资产造法", desc: "造人、三/四视图、定版正本" },
        { id: "character-consistency", name: "角色一致性", desc: "同一角色跨镜不漂移" },
        { id: "character-continuity", name: "连续性圣经", desc: "人物与连戏一致性管理" },
        { id: "makeup-costume-designer", name: "妆造师", desc: "造型命题、妆发、配色面料、造型账" },
        { id: "comfyui-character-gen", name: "ComfyUI 角色生成", desc: "本地保身份角色生成工作流" },
        { id: "ai-drama-reference-art", name: "参考图提示词", desc: "角色/场景参考图与三视图提示词" },
        { id: "ksrmj", name: "KSRMJ 提示词", desc: "K 系 MJ 电影感出图提示词" },
    ] },
    { cat: "美术", items: [
        { id: "production-design", name: "场景与美术设计", desc: "地点档案、空间布局、道具分级" },
        { id: "color-environment-design", name: "色调与环境", desc: "电影色调规格与环境资产" },
        { id: "lighting-direction", name: "灯光师", desc: "逐镜光设计：动机、层级、连戏" },
        { id: "web-ui-design", name: "网页视觉设计", desc: "页面设计方向与双主题" },
        { id: "emil-design-eng", name: "交互手感", desc: "动效与微交互打磨" },
        { id: "impeccable", name: "界面审查", desc: "界面审查与打磨（纯文本）" },
        { id: "interface-design", name: "界面一致性", desc: "跨页面设计系统一致性" },
        { id: "motion-design", name: "动效设计", desc: "动效原则与节奏" },
    ] },
    { cat: "动作", items: [
        { id: "action-choreography-writing", name: "打戏编剧", desc: "动作场面节拍、胜负与代价" },
        { id: "action-direction", name: "动作导演", desc: "招式组合、发力与接触成立" },
        { id: "action-generation-direction", name: "打戏生成提示", desc: "打戏段落转视频生成提示方案" },
        { id: "video-generation-execution", name: "视频生成执行", desc: "逐镜分流、生成与拼接执行" },
        { id: "editing-release-workflow", name: "剪辑与发布流程", desc: "成片、连续性复核与发布" },
        { id: "ffmpeg", name: "FFmpeg", desc: "音视频处理与导出" },
    ] },
    { cat: "声音", items: [
        { id: "audio-sound-design", name: "音频与声音设计", desc: "配音、音效、配乐、混音与响度" },
    ] },
];
