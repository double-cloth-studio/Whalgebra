import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const sharedScript = await readFile(new URL("../../assets/ui/scripts/shared.js", import.meta.url), "utf8");

function readApiResponse(response) {
    const window = {};
    vm.runInNewContext(sharedScript, {
        window,
        document: {readyState: "loading", addEventListener() {}},
        fetch: async () => response
    });
    return window.WhalgebraUI.requestJson("/api/tools/status");
}

test("工具页面仅将明确的 API 成功响应视为已连接", async () => {
    assert.deepEqual(await readApiResponse(Response.json({ok: true})), {ok: true});
    for (const body of ["<html></html>", "null", "{}", '{"ok":"true"}']) {
        await assert.rejects(readApiResponse(new Response(body)), /无效响应/u);
    }
});

test("工具页面保留覆盖冲突的错误码及日志，普通 HTTP 错误显示状态码", async () => {
    const body = {ok: false, error: "目录已存在", code: "OUTPUT_EXISTS", logs: ["读取完成"]};
    await assert.rejects(readApiResponse(Response.json(body, {status: 409})), {
        message: body.error,
        code: body.code,
        logs: body.logs
    });
    await assert.rejects(readApiResponse(new Response(null, {status: 503})), /HTTP 503/u);
});
