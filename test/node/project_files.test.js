import assert from "node:assert/strict";
import {access, readdir, readFile, stat} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {buildPages} from "../../tools/cli/build_pages.js";
import {readReleases} from "../../tools/server/releases.js";
import {createServer} from "../../tools/server/run_server.js";
import {PROJECT_ROOT, temporaryDirectory} from "./helpers/temp_directory.js";

function assertPortalLinkTargets(html) {
    for (const [link] of html.matchAll(/<a\b[^>]*>/gu)) {
        if (/\bhref="#|\bdata-download=/u.test(link)) {
            assert.doesNotMatch(link, /\btarget=/u);
        } else {
            assert.match(link, /\btarget="_blank"/u);
            assert.match(link, /\brel="[^"]*\bnoopener\b/u);
        }
    }
}

test("The portal starts with public links only and never embeds build versions", async () => {
    const html = await readFile(path.join(PROJECT_ROOT, "index.html"), "utf8");
    assertPortalLinkTargets(html);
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
    for (const [link] of html.matchAll(/<a\b[^>]*data-download="[^"]+"[^>]*>/gu)) {
        assert.match(link, /aria-disabled="true"/u);
        assert.doesNotMatch(link, /\bhref=/u);
    }
});

test("Pages serves the release portal and calculator under the repository prefix without local tools", async (t) => {
    const root = await temporaryDirectory(t);
    const outputDir = path.join(root, "Whalgebra");
    await buildPages({outputDir});
    const {web, installers} = await readReleases(PROJECT_ROOT, {releaseOnly: true});
    const names = Object.values(installers).map(({name}) => name).sort();
    const files = ["assets", "index.html", "src"];
    if (names.length) {
        files.push("dist");
        assert.deepEqual((await readdir(path.join(outputDir, "dist"))).sort(), names);
    }
    assert.deepEqual((await readdir(outputDir)).sort(), files.sort());
    const {server, port} = await createServer(root, 0, false, () => {});
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${port}/Whalgebra/`;
    const html = await (await fetch(base + "#development")).text();
    assertPortalLinkTargets(html);
    assert.match(html, /<title>Release \| Whalgebra<\/title>/u);
    assert.doesNotMatch(html, /<script\b|development|portal-modes|data-service-status|\.\/(?:test|tools)\//iu);
    if (web) assert.ok(html.includes(web + " · In browser"));
    for (const [platform, format] of [["windows", "x64 · EXE"], ["android", "APK"]]) {
        const link = html.match(new RegExp(`<a [^>]*data-download="${platform}"[^>]*>[\\s\\S]*?</a>`, "u"))?.[0];
        assert.ok(link);
        const installer = installers[platform];
        if (!installer) {
            assert.match(link, /aria-disabled="true"/u);
            assert.match(link, /Unavailable/u);
            assert.doesNotMatch(link, /\s(?:href|download)="/u);
            continue;
        }
        const {name, version} = installer;
        assert.ok(link.includes(`href="./dist/${name}"`));
        assert.ok(link.includes(`download="${name}"`));
        assert.ok(link.includes((version ? version + " · " : "") + format));
        const id = link.match(/\bid="([^"]+)"/u)?.[1];
        assert.ok(id && link.includes(`begin="${id}.click"`));
        assert.match(link, /role="status"[\s\S]*Starting download…/u);
        assert.doesNotMatch(link, /aria-disabled|Unavailable|github\.com/u);
        const response = await fetch(base + "dist/" + name, {method: "HEAD", redirect: "error"});
        assert.equal(response.status, 200);
        assert.equal(Number(response.headers.get("content-length")), (await stat(path.join(PROJECT_ROOT, "dist", name))).size);
    }
    assert.ok(html.includes('href="./src/index.html"'));
    const app = new URL("./src/index.html", base);
    const calculator = await (await fetch(app)).text();
    assert.equal(calculator, await readFile(path.join(PROJECT_ROOT, "src/index.html"), "utf8"));
    for (const [page, url] of [[html, base], [calculator, app]]) {
        for (const [, ref] of page.matchAll(/\b(?:src|href)="(?!https:|data:)([^"]+)"/gu)) {
            const resource = new URL(ref, url);
            assert.ok(resource.href.startsWith(base), ref);
            assert.equal((await fetch(resource, {method: "HEAD"})).status, 200, ref);
        }
    }
    const css = new URL("assets/ui/styles/shared.css", base);
    for (const [, ref] of (await (await fetch(css)).text()).matchAll(/url\("([^"]+)"\)/gu)) {
        assert.equal((await fetch(new URL(ref, css), {method: "HEAD"})).status, 200, ref);
    }
    for (const name of ["assets/ui/scripts/portal.js", "api/releases", "test/web/", "tools/", "dist/Whalgebra.html"]) {
        assert.equal((await fetch(base + name)).status, 404, name);
    }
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
