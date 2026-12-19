import assert from "node:assert/strict";
import test from "node:test";
import { fetchPluginIndex, pluginResourceUrls, PluginError } from "@infinite-canvas/shared/plugins";

const index = { version: 1, plugins: [] };
const ok = () => Promise.resolve(new Response(JSON.stringify(index)));

test("下载源双源：jsDelivr 镜像优先，raw 回退", () => {
    assert.deepEqual(pluginResourceUrls("https://raw.githubusercontent.com/a/b/main/index.json"), [
        "https://cdn.jsdelivr.net/gh/a/b@main/index.json",
        "https://raw.githubusercontent.com/a/b/main/index.json",
    ]);
    assert.deepEqual(pluginResourceUrls("https://cdn.jsdelivr.net/gh/a/b@main/index.json"), [
        "https://cdn.jsdelivr.net/gh/a/b@main/index.json",
        "https://raw.githubusercontent.com/a/b/main/index.json",
    ]);
    assert.deepEqual(pluginResourceUrls("https://example.com/index.json"), ["https://example.com/index.json"]);
});

test("单源失败自动切另一源", async () => {
    const tried: string[] = [];
    const result = await fetchPluginIndex(async (url) => {
        tried.push(url);
        if (url.includes("jsdelivr")) throw new PluginError("PLUGIN_NETWORK_FAILED");
        return ok();
    }, "https://raw.githubusercontent.com/a/b/main/index.json");
    assert.equal(result.plugins.length, 0);
    assert.equal(tried.length, 2);
});

test("双源都失败报网络失败，内容不对报地址无效", async () => {
    await assert.rejects(
        fetchPluginIndex(async () => { throw new PluginError("PLUGIN_NETWORK_FAILED"); }, "https://cdn.jsdelivr.net/gh/a/b@main/index.json"),
        { code: "PLUGIN_NETWORK_FAILED" },
    );
    await assert.rejects(
        fetchPluginIndex(async () => new Response("not json"), "https://example.com/index.json"),
        { code: "PLUGIN_REGISTRY_INVALID" },
    );
    await assert.rejects(
        fetchPluginIndex(async () => new Response(JSON.stringify({ version: 2 })), "https://example.com/index.json"),
        { code: "PLUGIN_REGISTRY_INVALID" },
    );
});
