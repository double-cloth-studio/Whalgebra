import assert from "node:assert/strict";
import {access, readdir, readFile} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {createServer} from "../../tools/server/run_server.js";
import {PROJECT_ROOT} from "./helpers/temp_directory.js";

test("The portal starts with public links only and never embeds build versions", async () => {
    const html = await readFile(path.join(PROJECT_ROOT, "index.html"), "utf8");
    const script = await readFile(path.join(PROJECT_ROOT, "assets/ui/scripts/portal.js"), "utf8");
    // SVG 路径中相邻的小数坐标也可能形似三段式版本号。
    const content = html.replace(/<svg\b[\s\S]*?<\/svg>/gu, "");
    assert.doesNotMatch(content + script, /\bv?\d+\.\d+\.\d+\b/u);
    assert.match(html, /<nav\b[^>]*class="portal-modes"[^>]*\bhidden\b/u);
    const development = [...html.matchAll(/<[^>]+\bdata-panel="development"[^>]*>/gu)];
    assert.ok(development.length > 0);
    for (const [element] of development) {
        assert.match(element, /\bhidden\b/u);
    }
    const links = html.match(/<nav\b[^>]*class="release-links"[^>]*>([\s\S]*?)<\/nav>/u)?.[1];
    assert.ok(links);
    const project = "https://github.com/double-cloth-studio/Whalgebra";
    assert.deepEqual(Array.from(links.matchAll(/href="([^"]+)"/gu), m => m[1]), [project, project + "/releases"]);
    assert.deepEqual(Array.from(html.matchAll(/data-download="([^"]+)"/gu), m => m[1]), ["windows", "android"]);
});

test("工作台、测试页和工具页的本地资源及表单端点可用", async (t) => {
    const {server, port} = await createServer(PROJECT_ROOT, 0, false, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${port}/`;
    const checked = new Set();
    for (const entry of ["", "test/web/index.html", "tools/web/reverse_build.html", "tools/web/svg_compressor.html"]) {
        const page = await fetch(base + entry);
        assert.equal(page.status, 200, entry);
        const html = await page.text();
        assert.match(html, /<title>[^<]+Whalgebra<\/title>/u);
        for (const [, ref] of html.matchAll(/\b(?:src|href)="([^"]+)"/gu)) {
            const target = new URL(ref, page.url);
            if (target.origin !== new URL(base).origin || checked.has(target.href)) {
                continue;
            }
            checked.add(target.href);
            const response = await fetch(target, {method: "HEAD"});
            assert.equal(response.status, 200, `${entry} 中的 ${ref} 不可用`);
        }
        if (entry.startsWith("tools/")) {
            const endpoint = html.match(/data-endpoint="([^"]+)"/u)?.[1];
            assert.ok(endpoint?.startsWith("/api/tools/"), entry);
            const response = await fetch(new URL(endpoint, base), {method: "OPTIONS"});
            assert.equal(response.status, 204, endpoint);
            assert.equal(response.headers.get("allow"), "POST, OPTIONS");
        }
    }
});

test("项目文档的相对链接和标题锚点有效", async () => {
    const files = ["README.md", "AGENTS.md", "tools/README.md", "test/README.md"];
    for (const name of await readdir(path.join(PROJECT_ROOT, "docs"))) {
        if (name.endsWith(".md")) {
            files.push("docs/" + name);
        }
    }
    for (const file of files) {
        const absolute = path.join(PROJECT_ROOT, file);
        const source = await readFile(absolute, "utf8");
        // 仅检查仓库文档使用的行内相对链接，跳过代码示例里的表达式。
        const prose = source.replace(/```[\s\S]*?```|`[^`\n]*`/gu, "");
        for (const [, link] of prose.matchAll(/\]\(((?:\.{1,2}\/|#)[^)]*)\)/gu)) {
            const [relative, fragment] = decodeURIComponent(link).split("#");
            const target = relative ? path.resolve(path.dirname(absolute), relative) : absolute;
            const message = `${file} 中的链接无效：${link}`;
            await access(target).catch((cause) => {
                throw new Error(message, {cause});
            });
            if (fragment && target.endsWith(".md")) {
                const markdown = await readFile(target, "utf8");
                const ids = Array.from(markdown.matchAll(/^#+ (.+)$/gmu), ([, title]) =>
                    title.trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replaceAll(" ", "-"));
                assert.ok(ids.includes(fragment), message);
            }
        }
    }
});
