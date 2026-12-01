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

// 安装一个仅覆盖 test/cases JSON 读取的 globalThis.fetch，返回卸载函数。
export function installCasesFetch() {
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (requestUrl, {signal} = {}) => {
        const filePath = resolveCaseFile(requestUrl);
        const text = await readFile(filePath, {encoding: "utf8", signal});
        return {
            ok: true,
            json: async () => JSON.parse(text)
        };
    };
    return () => {
        globalThis.fetch = previousFetch;
    };
}
