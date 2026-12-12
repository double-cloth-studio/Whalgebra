import {readFile} from "node:fs/promises";
import path from "node:path";
import {PROJECT_ROOT} from "./temp_directory.js";

// 在 Node 中按测试控制台的相对路径读取清单和用例。
const CASES_DIR = path.join(PROJECT_ROOT, "test", "cases");

function resolveCaseFile(requestUrl) {
    const match = /^\.\.\/cases\/([^/?#]+\.json)(?:\?[^#]*)?$/u.exec(String(requestUrl));
    const fileName = match && decodeURIComponent(match[1]);
    if (!fileName || /[/\\:]/u.test(fileName)) {
        throw new Error(`测试用例 fetch 兜底不支持的 URL：${requestUrl}`);
    }
    return path.join(CASES_DIR, fileName);
}

// 只为本次执行提供文件读取，避免并发测试互相覆盖全局 fetch。
export async function fetchCases(requestUrl, {signal} = {}) {
    const filePath = resolveCaseFile(requestUrl);
    const text = await readFile(filePath, {encoding: "utf8", signal});
    return {ok: true, json: async () => JSON.parse(text)};
}
