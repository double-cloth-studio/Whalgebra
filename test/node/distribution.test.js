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

function normalizeAssetTags(html) {
    // 只整理拆分工具生成的外链标签。保留标签顺序、属性值和其余页面内容。
    return html.replace(/^[ \t]*<(script|link)\b([^<>]*)>/gmu, (tag, name, source) => {
        const attributes = new Map();
        const pattern = /[ \t\n]+([a-z][a-z0-9:-]*)[ \t\n]*=[ \t\n]*(?:"([^"]*)"|'([^']*)')/gyu;
        let end = 0;
        for (const [raw, key, doubleQuoted, singleQuoted] of source.matchAll(pattern)) {
            if (attributes.has(key)) {
                return tag;
            }
            attributes.set(key, doubleQuoted ?? singleQuoted);
            end += raw.length;
        }
        // 未完整识别或出现重复属性时按原文比较，避免掩盖加载行为变化。
        const url = attributes.get(name === "script" ? "src" : "href");
        if (/[^ \t\n]/u.test(source.slice(end)) || !url?.startsWith("./")) {
            return tag;
        }
        const sorted = [...attributes.keys()].sort().map(key => `${key}=${JSON.stringify(attributes.get(key))}`);
        return `<${name} ${sorted.join(" ")}>`;
    });
}

function normalizeScript(text) {
    // 跳过反引号片段和反斜杠续行，保留 Worker 模板内的空白及可能影响自动分号插入的换行。
    return text.replace(/`(?:\\[\s\S]|[^`\\])*`|\\\n[ \t]*|^([ \t]+)/gmu,
        (match, indent) => indent ? "" : match);
}

async function digest(root, name) {
    let text = (await readFile(path.join(root, name), "utf8")).replaceAll("\r\n", "\n");
    if (name === "index.html") {
        text = normalizeAssetTags(text);
    } else if (name.endsWith(".js")) {
        text = normalizeScript(text);
    }
    // 避免断言失败时将数 MB 的数据写入 CI 日志。
    return createHash("sha256").update(text).digest("hex");
}

test("Asset formatting preserves load order, paths and attribute values", () => {
    const script = '<script id="main" src="./js/main.js" type="text/javascript"></script>';
    const link = '<link rel="stylesheet" href="./css/main.css">';
    const html = script + "\n" + link;
    const expected = normalizeAssetTags(html);
    assert.equal(normalizeAssetTags(
        '  <script type="text/javascript"\n src="./js/main.js"  id="main"></script>\n' +
        "<link href='./css/main.css' rel = 'stylesheet'>"
    ), expected);
    assert.notEqual(normalizeAssetTags(link + "\n" + script), expected);
    assert.notEqual(normalizeAssetTags(html.replace("main.js", "other.js")), expected);
    assert.notEqual(normalizeAssetTags(html.replace("main.js", "main .js")), expected);
    assert.notEqual(normalizeAssetTags(html.replace("src=", 'src="./other.js" src=')), expected);
    assert.notEqual(normalizeAssetTags(html.replace("src=", "async src=")), expected);
});

test("Script indentation preserves literals, tokens and line breaks", () => {
    assert.equal(normalizeScript("  run();\n\tend();"), "run();\nend();");
    assert.notEqual(normalizeScript("return 'a b';"), normalizeScript("return 'ab';"));
    assert.notEqual(normalizeScript("a + ++b;"), normalizeScript("a++ + b;"));
    assert.notEqual(normalizeScript("return `a\n b`;"), normalizeScript("return `a\nb`;"));
    assert.notEqual(normalizeScript("return 'a\\\n b';"), normalizeScript("return 'a\\\nb';"));
    assert.notEqual(normalizeScript("return\n  value;"), normalizeScript("return value;"));
});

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
