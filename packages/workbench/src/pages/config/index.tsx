import { AppConfigPanel } from "@workbench/components/layout/app-config-modal";

// 独立的配置整页：与设置弹窗共用同一份设置面板（渠道 / Agent配置 / 插件 / 外观 / 本地代理 / 对象存储 / 偏好设置 / 提示词来源 / 本地存储）；弹窗保留给画布、创作页等需要中断当前流程时打开设置的入口。
export default function ConfigPage() {
    return <main className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-stone-800 dark:text-stone-100">
        <header className="shrink-0 px-4 pt-6 sm:px-6">
            <h1 className="m-0 text-2xl font-semibold text-stone-950 dark:text-stone-100">配置</h1>
        </header>
        <div className="min-h-0 flex-1 px-4 py-4 sm:px-6">
            <AppConfigPanel rootClassName="h-full" />
        </div>
    </main>;
}
