import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readdir, readFile} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {reverseBuild} from "../../tools/cli/reverse_build.js";
import {PROJECT_ROOT, temporaryDirectory} from "./helpers/temp_directory.js";

async function listFiles(root, relative = "") {
    const files = [];
    for (const entry of await readdir(path.join(root, relative), {withFileTypes: true})) {
        const name = path.join(relative, entry.name);
        if (entry.isDirectory()) {
            files.push(...await listFiles(root, name));
        } else {
            assert.ok(entry.isFile(), `部署目录只允许普通文件和目录，发现 ${name}`);
            files.push(name);
        }
    }
    return files.sort();
}

async function digest(root, name) {
    const text = await readFile(path.join(root, name), "utf8");
    // 只忽略跨平台检出时的换行差异，避免断言失败时将数 MB 的数据写入 CI 日志。
    return createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex");
}

test("单文件逆向构建与 Pages 部署源码逐文件一致", async (t) => {
    const preview = path.join(await temporaryDirectory(t), "preview");
    const source = path.join(PROJECT_ROOT, "src");
    const result = await reverseBuild({
        outputDir: preview, logger() {
        }
    });
    const files = await listFiles(preview);
    assert.deepEqual(await listFiles(source), files);
    assert.ok(result.jsCount > 0 && result.cssCount > 0);
    const html = await readFile(result.outputHtmlPath, "utf8");
    for (const file of files) {
        assert.equal(await digest(source, file), await digest(preview, file), `发行版与 src 中的 ${file} 不一致`);
        if (/\.(js|css)$/u.test(file)) {
            const url = "./" + file.split(path.sep).map(encodeURIComponent).join("/");
            assert.ok(html.includes(`"${url}"`), `部署入口未引用 ${url}`);
        }
    }
});
