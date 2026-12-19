import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { menus, nodeTools, pages, projectData } from "@infinite-canvas/plugin-sdk/builtin";
import { editorPage } from "./pages/Editor";
import { addToTimelineTool } from "./nodeTools/add-to-timeline";
import { nodeContextMenu } from "./menus/node-context";
import { TIMELINE_DOMAIN } from "./lib/pending-nodes";
import "./styles.css";

export default definePlugin({
    contributions: [
        contribute(pages, { id: editorPage.id, value: editorPage }),
        // 域 id 受宿主 schema 限制只能用 [a-z0-9-]，贡献 id 用 evercut:timeline，domain 为 timeline。
        contribute(projectData, { id: "evercut:timeline", value: { id: TIMELINE_DOMAIN, dataVersion: 1 } }),
        contribute(nodeTools, { id: "evercut:add-to-timeline", value: addToTimelineTool }),
        contribute(menus, { id: nodeContextMenu.id, value: nodeContextMenu }),
    ],
});
