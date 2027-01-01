import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {access, cp, mkdir, readdir, readFile, rename, stat, symlink, writeFile} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {pathToFileURL} from "node:url";
import {buildPages} from "../../tools/cli/build_pages.js";
import {readReleases} from "../../tools/server/releases.js";
import {createServer} from "../../tools/server/run_server.js";
import {PROJECT_ROOT, temporaryDirectory} from "./helpers/temp_directory.js";

function assertPortalLinkTargets(html) {
    for (const [link] of html.matchAll(/<a\b[^>]*>/gu)) {
        if (/\bhref="https:\/\/github\.com\//u.test(link)) {
            assert.match(link, /\btarget="_blank"/u);
            assert.match(link, /\brel="[^"]*\bnoopener\b/u);
            assert.match(link, /\brel="[^"]*\bnoreferrer\b/u);
        } else {
            assert.doesNotMatch(link, /\btarget=/u, link);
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

// 在独立项目中验证冲突，任何实现下都不会将仓库目录用作输出。
async function pagesFixture(t) {
    const root = await temporaryDirectory(t);
    for (const name of ["tools", "package.json", "index.html"]) {
        await cp(path.join(PROJECT_ROOT, name), path.join(root, name), {recursive: true});
    }
    for (const directory of ["src/js", "src/css", "assets/images/icons", "assets/ui/styles", "assets/ui/fonts", "dist"]) {
        await mkdir(path.join(root, directory), {recursive: true});
    }
    for (const name of ["src/.nojekyll", "src/js/app.js", "src/js/draft.js", "src/.env", "assets/images/icons/logo.png",
        "assets/ui/styles/portal.css", "assets/ui/styles/shared.css", "assets/ui/fonts/LXGWWenKaiMono-Regular.ttf",
        "assets/ui/fonts/LXGWWenKaiMono-Medium.ttf", "assets/ui/fonts/SourceCodePro-Regular.ttf",
        "assets/ui/fonts/SourceCodePro-Bold.ttf", "dist/whalgebra.apk"]) {
        await writeFile(path.join(root, name), "fixture");
    }
    await writeFile(path.join(root, "src/index.html"), `<!-- <script src="./js/draft.js"></script> -->
        <script data-src="./js/draft.js" src = './js/app.js'></script>`);
    const {buildPages} = await import(pathToFileURL(path.join(root, "tools/cli/build_pages.js")));
    const {withStagedDirectories} = await import(pathToFileURL(path.join(root, "tools/shared/filesystem.js")));
    return {root, buildPages, withStagedDirectories};
}

test("Pages accepts a project root alias while still rejecting redirected resources", async (t) => {
    const {root} = await pagesFixture(t);
    const alias = path.join(await temporaryDirectory(t), "project");
    await symlink(root, alias, "junction");
    // 保留模块路径中的目录别名，在没有 Windows 短文件名的平台上也能复现。
    const run = () => spawnSync(process.execPath, [
        "--preserve-symlinks", "--preserve-symlinks-main", path.join(alias, "tools/cli/build_pages.js"), "--force"
    ], {cwd: root, encoding: "utf8", timeout: 10_000});
    const built = run();
    assert.equal(built.status, 0, built.error?.message ?? built.stderr);
    const output = path.join(root, "tmp/pages/src/js/app.js");
    assert.equal(await readFile(output, "utf8"), "fixture");
    await rename(path.join(root, "src/js"), path.join(root, "other"));
    await symlink(path.join(root, "other"), path.join(root, "src/js"), "junction");
    const rejected = run();
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /INVALID_PAGE_RESOURCE/u);
    assert.equal(await readFile(output, "utf8"), "fixture");
});

test("Pages protects all input directories and their physical aliases", async (t) => {
    const {root, buildPages, withStagedDirectories} = await pagesFixture(t);
    await symlink(path.join(root, "assets"), path.join(root, "alias"), "junction");
    for (const directory of ["dist", "assets/ui", "alias/images", "src/js", "src/site"]) {
        await assert.rejects(buildPages({outputDir: path.join(root, directory), force: true}), {code: "UNSAFE_OUTPUT"});
    }
    assert.equal(await readFile(path.join(root, "dist/whalgebra.apk"), "utf8"), "fixture");
    await withStagedDirectories([path.join(root, "src/js/build")], {}, async () => {
        await assert.rejects(buildPages({outputDir: path.join(root, "site")}), {code: "OUTPUT_BUSY"});
    });
});

test("Pages includes only referenced app resources and preserves a site on redirected input", async (t) => {
    const {root, buildPages} = await pagesFixture(t);
    const outputDir = path.join(root, "site");
    await buildPages({outputDir});
    assert.deepEqual(await readdir(path.join(outputDir, "src/js")), ["app.js"]);
    assert.ok(!(await readdir(path.join(outputDir, "src"))).includes(".env"));
    const html = await readFile(path.join(outputDir, "index.html"), "utf8");
    assert.match(html, /download="whalgebra.apk"/u);
    assert.match(html, /data-download="windows" aria-disabled="true"/u);
    await rename(path.join(root, "src/js"), path.join(root, "other"));
    await symlink(path.join(root, "other"), path.join(root, "src/js"), "junction");
    await assert.rejects(buildPages({outputDir, force: true}), {code: "INVALID_PAGE_RESOURCE"});
    await writeFile(path.join(root, "src/index.html"), '<script src="./js/..%2Fother/app.js"></script>');
    await assert.rejects(buildPages({outputDir, force: true}), {code: "INVALID_PAGE_RESOURCE"});
    await writeFile(path.join(root, "src/index.html"), " ");
    await assert.rejects(buildPages({outputDir, force: true}), {code: "INVALID_PAGE_RESOURCE"});
    await writeFile(path.join(root, "src/index.html"), '<script src="./js/%zz.js"></script>');
    await assert.rejects(buildPages({outputDir, force: true}), {code: "INVALID_PAGE_RESOURCE"});
    await writeFile(path.join(root, "src/index.html"), Buffer.from([0xff]));
    await assert.rejects(buildPages({outputDir, force: true}), {code: "INVALID_INPUT_FILE"});
    assert.equal(await readFile(path.join(outputDir, "index.html"), "utf8"), html);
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
        if (entry) {
            const workspace = html.match(/<a\b[^>]*\bdata-workspace\b[^>]*>/u)?.[0];
            assert.match(workspace, /\bhref="\.\.\/\.\.\/index\.html"/u);
            assert.match(workspace, /\brel="noopener"/u);
            assert.doesNotMatch(workspace, /\btarget=/u);
        }
    }
});

test("Tool forms associate path guidance and replacement warnings with the affected controls", async () => {
    for (const file of ["reverse_build", "svg_compressor"]) {
        const html = await readFile(path.join(PROJECT_ROOT, "tools/web", file + ".html"), "utf8");
        const control = name => html.match(new RegExp(`<input\\b[^>]*\\bname="${name}"[^>]*>`, "u"))?.[0];
        const targets = file === "reverse_build" ? ["outputDir", "force"] : ["outputDir", "tempDir"];
        for (const name of targets) {
            assert.match(control(name), /aria-describedby="[^"]*\boverwrite-hint\b/u);
        }
        assert.match(control("outputDir"), /aria-describedby="[^"]*\bpath-hint\b/u);
        if (file === "svg_compressor") {
            assert.match(control("inputDir"), /aria-describedby="path-hint"/u);
        }
        assert.match(html, /id="path-hint"[^>]*>[^<]*<code>/u);
        assert.match(html, /id="overwrite-hint"[^>]*>[^<]*replace/iu);
    }
});

function documentReferences(source) {
    const markdown = source.replace(/```[\s\S]*?```/gu, "");
    const headings = new Set(Array.from(markdown.matchAll(/^#+ (.+)$/gmu), ([, title]) =>
        title.trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replaceAll(" ", "-")));
    // 代码示例中的词元也可能形似链接。主页截图使用带宽度的 HTML 标签。
    const prose = markdown.replace(/`[^`\n]*`/gu, "");
    const links = new Set();
    for (const [, link] of prose.matchAll(/\]\(((?:\.{1,2}\/|#)[^)]*)\)/gu)) links.add(link);
    for (const [, image] of prose.matchAll(/<img\b[^>]*\bsrc=["'](\.{1,2}\/[^"']+)["']/giu)) links.add(image);
    return {links, headings};
}

test("Documentation checks include HTML images and ignore links and headings in code", () => {
    const {links, headings} = documentReferences([
        "# A title", "<img src='./image.png' width='640'>", "[Top](#a-title)",
        "`[inline](./fake)`", "```sh", "# Script comment", "[demo](./example)", "```"
    ].join("\n"));
    assert.deepEqual(links, new Set(["#a-title", "./image.png"]));
    assert.deepEqual(headings, new Set(["a-title"]));
});

test("项目文档的相对链接和标题锚点有效", async () => {
    const files = ["README.md", "AGENTS.md", "tools/README.md", "test/README.md"];
    for (const name of await readdir(path.join(PROJECT_ROOT, "docs"))) {
        if (name.endsWith(".md")) {
            files.push("docs/" + name);
        }
    }
    const documents = new Map();
    for (const file of files) {
        const absolute = path.join(PROJECT_ROOT, file);
        documents.set(absolute, documentReferences(await readFile(absolute, "utf8")));
    }
    const checked = new Set();
    for (const [absolute, {links}] of documents) {
        for (const link of links) {
            const [relative, fragment] = link.split("#").map(decodeURIComponent);
            const target = relative ? path.resolve(path.dirname(absolute), relative) : absolute;
            const message = `Broken link in ${path.relative(PROJECT_ROOT, absolute)}: ${link}`;
            if (target.endsWith(".md")) {
                assert.ok(documents.has(target), message);
                if (fragment) assert.ok(documents.get(target).headings.has(fragment), message);
            } else if (!checked.has(target)) {
                await access(target).catch((cause) => {
                    throw new Error(message, {cause});
                });
                checked.add(target);
            }
        }
    }
});
