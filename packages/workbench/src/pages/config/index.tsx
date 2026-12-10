import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useConfigStore } from "@workbench/stores/use-config-store";

// 第一阶段过渡页：独立的配置页在后续阶段实现；导航里的「配置」先打开现有的设置弹窗。
export default function ConfigPage() {
    const navigate = useNavigate();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    useEffect(() => {
        openConfigDialog();
        navigate("/", { replace: true });
        // 只在进入 /config 时打开一次设置弹窗。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <main className="flex h-full items-center justify-center px-6">
        <p className="text-sm text-muted-foreground">正在打开设置…</p>
    </main>;
}
