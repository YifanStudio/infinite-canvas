import { useNavigate } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

// 第一阶段占位页：发布账号功能在后续阶段实现，这里只提示、不做假功能。
export default function AccountsPage() {
    const navigate = useNavigate();
    return <main className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <h1 className="text-xl font-semibold">发布账号</h1>
        <p className="text-sm text-muted-foreground">发布账号功能在后续阶段推出，敬请期待。</p>
        <Button type="button" onClick={() => navigate("/")}>返回首页</Button>
    </main>;
}
