import { FileText, Home, Image, Images, Maximize2, Send, Settings, Video } from "lucide-react";

export const navigationTools = [
    {
        slug: "home",
        label: "首页",
        icon: Home,
        to: "/",
    },
    {
        slug: "canvas",
        label: "我的画布",
        icon: Maximize2,
    },
    {
        slug: "image",
        label: "生图工作台",
        icon: Image,
        to: "/create?type=image",
    },
    {
        slug: "video",
        label: "视频创作台",
        icon: Video,
        to: "/create?type=video",
    },
    {
        slug: "prompts",
        label: "提示词库",
        icon: FileText,
    },
    {
        slug: "assets",
        label: "我的资产",
        icon: Images,
    },
    {
        slug: "accounts",
        label: "发布账号",
        icon: Send,
    },
    {
        slug: "config",
        label: "配置",
        icon: Settings,
    },
] as const;
