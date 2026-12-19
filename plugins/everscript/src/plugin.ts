import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { pages, projectData } from "@infinite-canvas/plugin-sdk/builtin";
import { scriptDeskPage, SCRIPT_DOMAIN } from "./pages/ScriptDesk";
import "./styles.css";

export default definePlugin({
    contributions: [
        contribute(pages, { id: scriptDeskPage.id, value: scriptDeskPage }),
        // 域 id 受宿主 schema 限制只能用 [a-z0-9-]，贡献 id 用 everscript:script，domain 为 script。
        contribute(projectData, { id: "everscript:script", value: { id: SCRIPT_DOMAIN, dataVersion: 1 } }),
    ],
});
