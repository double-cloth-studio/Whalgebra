import assert from "node:assert/strict";
import {once} from "node:events";
import {appendFileSync} from "node:fs";
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import {PassThrough} from "node:stream";
import test from "node:test";
import {createRequestHandler, createServer, parseArguments} from "../../tools/server/run_server.js";
import {canServe} from "../../tools/server/access_policy.js";
import {readReleases} from "../../tools/server/releases.js";
import {withStagedDirectories} from "../../tools/shared/filesystem.js";
import {PROJECT_ROOT, temporaryDirectory} from "./helpers/temp_directory.js";

async function startServer(t, directory, lan = false, options) {
    const {server, port} = await createServer(directory, 0, lan, () => {
    }, options);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return {server, port, url: `http://127.0.0.1:${port}`};
}

async function projectTemporaryDirectory(t, prefix) {
    const tmpRoot = path.join(PROJECT_ROOT, "tmp");
    await mkdir(tmpRoot, {recursive: true});
    const directory = await mkdtemp(path.join(tmpRoot, prefix));
    t.after(() => rm(directory, {recursive: true, force: true}));
    return directory;
}

function postJson(url, body, headers = {}) {
    return fetch(url, {
        method: "POST",
        headers: {"Content-Type": "application/json", ...headers},
        body: JSON.stringify(body)
    });
}

test("静态服务器默认仅本机监听并提供安全响应头", async (t) => {
    const directory = await temporaryDirectory(t);
    await mkdir(path.join(directory, "empty"), {recursive: true});
    await writeFile(path.join(directory, "index.html"), "server-ok", "utf8");
    await writeFile(path.join(directory, "font.ttf"), "font-ok", "utf8");
    const {server, port} = await startServer(t, directory);
    assert.equal(server.address().address, "127.0.0.1");

    const response = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(await response.text(), "server-ok");
    assert.equal(response.headers.get("cache-control"), "no-cache, no-store, must-revalidate");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "same-origin");

    const options = await fetch(`http://127.0.0.1:${port}/anything`, {method: "OPTIONS"});
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("allow"), "GET, HEAD, OPTIONS");

    const font = await fetch(`http://127.0.0.1:${port}/font.ttf`);
    assert.equal(font.headers.get("content-type"), "font/ttf");

    const directoryListing = await fetch(`http://127.0.0.1:${port}/empty/`);
    assert.equal(directoryListing.status, 403);
    assert.doesNotMatch(await directoryListing.text(), /Directory listing/u);

    const redirect = await fetch(`http://127.0.0.1:${port}/empty?tab=2`, {redirect: "manual"});
    assert.equal(redirect.headers.get("location"), "/empty/?tab=2");
    await mkdir(path.join(directory, "empty", "index.html"));
    assert.equal((await fetch(`http://127.0.0.1:${port}/empty/`)).status, 404);
    await writeFile(path.join(directory, "..draft"), "preview");
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/..draft`)).text(), "preview");
});

test("工具状态接口不暴露项目绝对路径", async (t) => {
    const directory = await temporaryDirectory(t);
    const {port} = await startServer(t, directory);

    const response = await fetch(`http://127.0.0.1:${port}/api/tools/status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {ok: true});
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/releases`)).status, 404);
});

test("Release versions come from HTML headers and the newest available installer for each platform", async (t) => {
    const root = await temporaryDirectory(t);
    const dist = path.join(root, "dist");
    assert.deepEqual(await readReleases(root), {development: true, standalone: null, web: null, installers: {}});
    await mkdir(dist);
    await mkdir(path.join(root, "src"));
    await writeFile(path.join(root, "src/index.html"), "<!-- Whalgebra Version: v7.0.0 | Updated: today -->");
    await writeFile(path.join(dist, "Whalgebra.html"), "<!-- Whalgebra Version: v6.1.2 -->");
    for (const name of ["whalgebra-v1.9.0.apk", "whalgebra-v1.10.0.apk", "whalgebra-win-x64.exe", "test-v9.0.0.apk"]) {
        await writeFile(path.join(dist, name), "installer");
    }
    await writeFile(path.join(dist, "whalgebra-v2.0.0.apk"), "version https://git-lfs.github.com/spec/v1\n");
    await mkdir(path.join(dist, "whalgebra-v3.0.0.apk"));
    assert.deepEqual(await readReleases(root), {
        development: true, standalone: "v6.1.2", web: "v7.0.0", installers: {
            windows: {name: "whalgebra-win-x64.exe", version: null},
            android: {name: "whalgebra-v1.10.0.apk", version: "v1.10.0"}
        }
    });
    await writeFile(path.join(root, "src/index.html"), "<!-- Whalgebra Version: unknown -->");
    assert.equal((await readReleases(root)).web, null);
});

test("Release discovery resolves the root alias but still rejects a redirected dist directory", async (t) => {
    const parent = await temporaryDirectory(t);
    const root = path.join(parent, "project");
    const alias = path.join(parent, "alias");
    const outside = path.join(parent, "outside");
    await mkdir(path.join(root, "src"), {recursive: true});
    await writeFile(path.join(root, "src/index.html"), "<!-- Whalgebra Version: v2.1.0 -->");
    await mkdir(outside);
    await writeFile(path.join(outside, "Whalgebra.html"), "<!-- Whalgebra Version: v9.0.0 -->");
    await writeFile(path.join(outside, "whalgebra-v9.0.0.apk"), "installer");
    await symlink(outside, path.join(root, "dist"), "junction");
    await symlink(root, alias, "junction");
    assert.deepEqual(await readReleases(alias), {
        development: true, standalone: null, web: "v2.1.0", installers: {}
    });
});

test("Release candidates fall back independently and reflect replacements immediately", async (t) => {
    const root = await temporaryDirectory(t);
    const dist = path.join(root, "dist");
    await mkdir(dist);
    const apk = path.join(dist, "whalgebra-v10.0.0.apk");
    const exe = path.join(dist, "whalgebra-v2.1.0-win-x64.exe");
    await writeFile(path.join(dist, "whalgebra.apk"), "unversioned");
    await writeFile(path.join(dist, "whalgebra-v9.8.7.apk"), "older");
    await writeFile(apk, "");
    await writeFile(exe, "version https://git-lfs.github.com/spec/v1\n");
    const read = async () => (await readReleases(root, {releaseOnly: true})).installers;
    assert.deepEqual(await read(), {android: {name: "whalgebra-v9.8.7.apk", version: "v9.8.7"}});
    await writeFile(apk, "latest");
    await writeFile(exe, "installer");
    assert.deepEqual(await read(), {
        android: {name: path.basename(apk), version: "v10.0.0"},
        windows: {name: path.basename(exe), version: "v2.1.0"}
    });
    await rm(apk);
    await rm(path.join(dist, "whalgebra-v9.8.7.apk"));
    assert.deepEqual((await read()).android, {name: "whalgebra.apk", version: null});
});

test("Release discovery ignores redirected directories and unrelated files stay private on LAN", async (t) => {
    const root = await temporaryDirectory(t);
    const outside = await temporaryDirectory(t);
    await writeFile(path.join(outside, "Whalgebra.html"), "<!-- Whalgebra Version: v1.0.0 -->");
    await writeFile(path.join(outside, "whalgebra-v1.0.0.apk"), "installer");
    await symlink(outside, path.join(root, "dist"), "junction");
    assert.deepEqual(await readReleases(root), {development: true, standalone: null, web: null, installers: {}});
    for (const name of ["other.exe", "whalgebra-v1.0.0.exe", "nested/whalgebra-v1.0.0.apk", "test.apk"]) {
        assert.equal(canServe(PROJECT_ROOT, path.join(PROJECT_ROOT, "dist", name), true), false);
    }
});

test("Release metadata is read-only and its downloads resolve on both local and LAN servers", async (t) => {
    for (const lan of [false, true]) {
        const {url} = await startServer(t, PROJECT_ROOT, lan);
        const endpoint = url + "/api/releases";
        const response = await fetch(endpoint);
        assert.equal(response.status, 200);
        const data = await response.json();
        assert.deepEqual(data, {ok: true, ...await readReleases(PROJECT_ROOT)});
        assert.equal((await fetch(endpoint, {method: "POST"})).status, 405);
        for (const [platform, {name}] of Object.entries(data.installers)) {
            const file = await fetch(url + "/dist/" + name, {method: "HEAD"});
            assert.equal(file.status, 200, name);
            assert.equal(file.headers.get("content-type"), platform === "windows"
                ? "application/vnd.microsoft.portable-executable" : "application/vnd.android.package-archive");
        }
    }
});

test("Release-only startup exposes the web app and downloads without development pages or APIs", async (t) => {
    assert.equal(parseArguments([]).releaseOnly, false);
    for (const args of [["--release"], ["--release", "--lan"]]) {
        const options = parseArguments(args);
        assert.equal(options.releaseOnly, true);
        const {url} = await startServer(t, PROJECT_ROOT, options.lan, options);
        const info = await (await fetch(url + "/api/releases")).json();
        assert.equal(info.development, false);
        assert.equal(info.standalone, null);
        const downloads = Object.values(info.installers).map(file => "/dist/" + file.name);
        for (const route of ["/", "/index.html", "/src/", "/assets/ui/scripts/portal.js", ...downloads]) {
            assert.equal((await fetch(url + route, {method: "HEAD"})).status, 200, route);
        }
        for (const route of ["/test/web/", "/tools/web/reverse_build.html", "/test/cases/test_suites.json",
            "/dist/Whalgebra.html", "/assets/ui/scripts/tool_form.js", "/package.json", "/api/tools/status"]) {
            assert.equal((await fetch(url + route + "?mode=development")).status, 404, route);
        }
        for (const tool of ["reverse-build", "svg-compressor"]) {
            assert.equal((await fetch(url + "/api/tools/" + tool, {method: "OPTIONS"})).status, 404);
            assert.equal((await postJson(url + "/api/tools/" + tool, {invalid: true})).status, 404);
        }
    }
});

test("Release font access is limited to portal resources on both sides of a junction", async (t) => {
    const root = await temporaryDirectory(t);
    const fonts = path.join(root, "assets/ui/fonts");
    await mkdir(fonts, {recursive: true});
    await writeFile(path.join(fonts, "draft.txt"), "private");
    await writeFile(path.join(fonts, "SourceCodePro-Bold.ttf"), "font");
    await symlink(fonts, path.join(root, "src"), "junction");
    const {url} = await startServer(t, root, false, {releaseOnly: true});
    assert.equal((await fetch(url + "/assets/ui/fonts/SourceCodePro-Bold.ttf")).status, 200);
    for (const name of ["/assets/ui/fonts/draft.txt", "/src/draft.txt"]) {
        assert.equal((await fetch(url + name)).status, 404);
    }
});

test("A growing file never sends bytes beyond its declared length", async (t) => {
    const root = await temporaryDirectory(t);
    const alias = path.join(await temporaryDirectory(t), "server");
    await symlink(root, alias, "junction");
    const file = path.join(root, "file.txt");
    await writeFile(file, "first");
    const response = new PassThrough();
    let body = "";
    response.on("data", (chunk) => body += chunk);
    // 在响应长度确定后、读取内容前追加，避免依赖网络时序。
    response.setHeader = (name, value) => {
        if (name === "Content-Length") {
            assert.equal(value, "5");
            appendFileSync(file, "second");
        }
    };
    // 通过服务入口解析根目录别名，静态文件处理器只接收实际路径。
    const handle = createRequestHandler(alias, () => {});
    await handle({method: "GET", url: "/file.txt", headers: {host: "localhost"}, socket: {localPort: 80}}, response);
    assert.equal(body, "first");
    assert.equal(await readFile(file, "utf8"), "firstsecond");
});

test("A cancelled download does not interrupt other requests or pin an old response", async (t) => {
    const root = await temporaryDirectory(t);
    const file = path.join(root, "download.apk");
    await writeFile(file, Buffer.alloc(4 * 1024 * 1024, 7));
    const {url} = await startServer(t, root);
    const endpoint = url + "/download.apk";
    const response = await fetch(endpoint);
    assert.equal(response.headers.get("content-length"), "4194304");
    const reader = response.body.getReader();
    assert.ok((await reader.read()).value.length);
    await reader.cancel();
    await writeFile(file, "new");
    assert.equal(await (await fetch(endpoint)).text(), "new");
    await writeFile(file, "");
    assert.equal((await (await fetch(endpoint)).arrayBuffer()).byteLength, 0);
});

test("局域网模式只开放工作台、计算器和预览资源，禁用工具 API", async (t) => {
    const {server, port} = await startServer(t, PROJECT_ROOT, true);
    assert.equal(server.address().address, "0.0.0.0");
    const baseUrl = `http://127.0.0.1:${port}`;

    for (const pathname of ["/", "/src/", "/dist/Whalgebra.html", "/assets/ui/styles/shared.css", "/test/web/index.html"]) {
        assert.equal((await fetch(`${baseUrl}${pathname}`, {method: "HEAD"})).status, 200, pathname);
    }
    for (const pathname of ["/package.json", "/tools/server/run_server.js", "/.gitignore"]) {
        assert.equal((await fetch(`${baseUrl}${pathname}`, {method: "HEAD"})).status, 404, pathname);
    }
    const status = await fetch(`${baseUrl}/api/tools/status`);
    assert.equal(status.status, 403);
    assert.equal((await status.json()).code, "TOOLS_DISABLED_IN_LAN");
    for (const tool of ["reverse-build", "svg-compressor"]) {
        const response = await fetch(`${baseUrl}/api/tools/${tool}`, {method: "POST"});
        assert.equal(response.status, 403, tool);
        assert.equal((await response.json()).code, "TOOLS_DISABLED_IN_LAN");
    }
    const options = await fetch(baseUrl, {method: "OPTIONS"});
    assert.equal(options.headers.get("allow"), "GET, HEAD, OPTIONS");
});

test("局域网自定义静态目录拒绝隐藏文件和指向目录外的链接", async (t) => {
    const directory = await temporaryDirectory(t);
    const externalDirectory = await temporaryDirectory(t);
    await writeFile(path.join(directory, "index.html"), "preview", "utf8");
    await writeFile(path.join(directory, ".private.txt"), "fixture", "utf8");
    await writeFile(path.join(directory, "preview.env"), "fixture", "utf8");
    await writeFile(path.join(externalDirectory, "index.html"), "fixture", "utf8");
    await symlink(externalDirectory, path.join(directory, "external"), "junction");
    const {port} = await startServer(t, directory, true);
    const baseUrl = `http://127.0.0.1:${port}`;

    assert.equal(await (await fetch(`${baseUrl}/`)).text(), "preview");
    for (const pathname of ["/.private.txt", "/preview.env", "/external/", "/external/index.html"]) {
        assert.equal((await fetch(`${baseUrl}${pathname}`, {method: "HEAD"})).status, 404, pathname);
    }
});

test("工具 API 拒绝跨源和非 JSON 请求", async (t) => {
    const directory = await temporaryDirectory(t);
    const {port} = await startServer(t, directory);
    const endpoint = `http://127.0.0.1:${port}/api/tools/reverse-build`;

    const crossOrigin = await postJson(endpoint, {}, {Origin: "http://example.invalid"});
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).code, "FORBIDDEN_ORIGIN");

    const formPost = await fetch(endpoint, {
        method: "POST",
        headers: {"Content-Type": "application/x-www-form-urlencoded"},
        body: "force=true"
    });
    assert.equal(formPost.status, 415);
    assert.equal((await formPost.json()).code, "UNSUPPORTED_MEDIA_TYPE");
});

test("Web 工具 API 限制可写目录", async (t) => {
    const directory = await temporaryDirectory(t);
    const {port} = await startServer(t, directory);
    const rootUrl = `http://127.0.0.1:${port}`;

    const reverseReject = await postJson(`${rootUrl}/api/tools/reverse-build`, {
        outputDir: "assets/api-output",
        force: true
    });
    assert.equal(reverseReject.status, 400);
    assert.equal((await reverseReject.json()).code, "PATH_NOT_ALLOWED");

    const svgReject = await postJson(`${rootUrl}/api/tools/svg-compressor`, {
        inputDir: "assets/images",
        outputDir: "tmp/output-css",
        tempDir: "tmp/output-svg"
    });
    assert.equal(svgReject.status, 400);
    assert.equal((await svgReject.json()).code, "PATH_NOT_ALLOWED");
});

test("Web 逆向构建允许输出到 tmp 目录", async (t) => {
    const directory = await temporaryDirectory(t);
    const {port} = await startServer(t, directory);

    const workspace = await projectTemporaryDirectory(t, "server-reverse-");
    const inputFile = path.join(workspace, "single.html");
    const outputDir = path.join(workspace, "output");
    await writeFile(inputFile, "<!doctype html><style>body { color: red; }</style><script>console.log('ok');</script>", "utf8");

    const response = await postJson(`http://127.0.0.1:${port}/api/tools/reverse-build`, {
        inputFile: path.relative(PROJECT_ROOT, inputFile),
        outputDir: path.relative(PROJECT_ROOT, outputDir),
        force: true
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.result.cssCount, 1);
    assert.equal(body.result.jsCount, 1);
    assert.match(await readFile(path.join(outputDir, "index.html"), "utf8"), /href="\.\/css\/extracted_/u);
});

test("服务器 CLI 参数解析默认不打开浏览器，并支持 --open 与 --no-open", () => {
    assert.equal(parseArguments([]).open, false);
    assert.equal(parseArguments(["--open"]).open, true);
    assert.equal(parseArguments(["--no-open"]).open, false);
    assert.equal(parseArguments(["--open", "--no-open"]).open, false);
    assert.equal(parseArguments(["--no-open", "--open"]).open, true);
});

test("服务器 CLI 参数解析默认关闭访问日志，并支持 --log 与 --no-log", () => {
    assert.equal(parseArguments([]).log, false);
    assert.equal(parseArguments(["--log"]).log, true);
    assert.equal(parseArguments(["--no-log"]).log, false);
    assert.equal(parseArguments(["--log", "--no-log"]).log, false);
    assert.equal(parseArguments(["--no-log", "--log"]).log, true);
});

test("端口须是完整十进制整数，服务根路径须为目录", async (t) => {
    for (const value of ["", "3.5", "20x", "1e2", "0x50", "65536"]) {
        assert.throws(() => parseArguments(["--port", value]), /Missing argument for --port|Port must be an integer from 0 to 65535/u);
    }
    assert.throws(() => parseArguments(["--dir", "--log"]), /Missing argument for --dir/u);
    assert.equal(parseArguments(["--port", "0"]).port, 0);
    assert.equal(parseArguments(["--port", "65535"]).port, 65535);
    const file = path.join(await temporaryDirectory(t), "file");
    await writeFile(file, "");
    await assert.rejects(createServer(file, 0, false), /Not a directory/u);
});

test("工具接口分别报告路由、方法、请求大小和字段错误", async (t) => {
    const {port} = await startServer(t, await temporaryDirectory(t));
    const base = `http://127.0.0.1:${port}/api/tools`;
    const endpoint = `${base}/reverse-build`;
    const outputDir = await projectTemporaryDirectory(t, "server-invalid-");
    for (const body of [null, [], "text", {outputDir, force: "false"}, {outputDir, noDedent: 0}, {outputDir, inputFile: " "}]) {
        const response = await postJson(endpoint, body);
        assert.equal(response.status, 400);
        assert.equal((await response.json()).code, "INVALID_ARGUMENT");
    }
    const empty = await fetch(endpoint, {method: "POST", headers: {"Content-Type": "application/json"}, body: ""});
    assert.equal((await empty.json()).code, "INVALID_JSON");
    const large = await postJson(endpoint, {text: "x".repeat(1024 * 1024)});
    assert.equal(large.status, 413);
    assert.equal((await large.json()).code, "BODY_TOO_LARGE");
    assert.equal((await postJson(`${base}/missing`, {})).status, 404);
    const wrongMethod = await fetch(endpoint);
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST, OPTIONS");
});

test("Oversized declared bodies are rejected before upload and chunked limits count bytes", async (t) => {
    const {url} = await startServer(t, await temporaryDirectory(t));
    const endpoint = url + "/api/tools/svg-compressor";
    const limit = 1024 * 1024;
    const headers = {"Content-Type": "application/json", "Content-Length": limit + 1};
    const request = http.request(endpoint, {method: "POST", headers});
    try {
        const received = once(request, "response", {signal: AbortSignal.timeout(3000)});
        request.flushHeaders();
        const [response] = await received;
        assert.equal(response.statusCode, 413);
        response.resume();
    } finally {
        request.destroy();
    }
    for (const bytes of [limit, limit + 1]) {
        const chunked = http.request(endpoint, {method: "POST", headers: {"Content-Type": "application/json"}});
        const received = once(chunked, "response");
        chunked.write(" ".repeat(bytes - 4));
        chunked.end("null");
        const [response] = await received;
        response.resume();
        assert.equal(response.statusCode, bytes === limit ? 400 : 413);
    }
});

test("Web 工具的目录检查包含实际父目录，拒绝链接到允许范围外的目标", async (t) => {
    const workspace = await projectTemporaryDirectory(t, "server-link-");
    const external = await temporaryDirectory(t);
    await symlink(external, path.join(workspace, "linked"), "junction");
    const {port} = await startServer(t, workspace);
    const url = `http://127.0.0.1:${port}`;
    const response = await postJson(`${url}/api/tools/reverse-build`, {
        outputDir: path.join(workspace, "linked", "new")
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "PATH_NOT_ALLOWED");
    await writeFile(path.join(external, "index.html"), "fixture");
    assert.equal((await fetch(`${url}/linked/`)).status, 404);

    await symlink(workspace, path.join(external, "outside"), "junction");
    for (const lanPreview of [false, true]) {
        const preview = http.createServer(createRequestHandler(path.join(workspace, "linked"), () => {
        }, {lanPreview}));
        preview.listen(0, "127.0.0.1");
        await once(preview, "listening");
        t.after(() => new Promise((resolve) => preview.close(resolve)));
        const previewUrl = `http://127.0.0.1:${preview.address().port}`;
        for (const pathname of ["/", "/index.html"]) {
            const response = await fetch(`${previewUrl}${pathname}`);
            assert.equal(response.status, 200);
            assert.equal(await response.text(), "fixture");
            assert.equal((await fetch(`${previewUrl}${pathname}`, {method: "HEAD"})).status, 200);
        }
        assert.equal((await fetch(`${previewUrl}/outside/`, {method: "HEAD"})).status, 404);
    }
});

test("字体仅在验证通过时复用，文件替换或删除后不会返回旧内容", async (t) => {
    const directory = await temporaryDirectory(t);
    const file = path.join(directory, "font.ttf");
    await writeFile(file, "first");
    const {url} = await startServer(t, directory);
    const endpoint = `${url}/font.ttf`;
    const first = await fetch(endpoint);
    assert.equal(await first.text(), "first");
    assert.equal(first.headers.get("cache-control"), "private, no-cache");
    const tag = first.headers.get("etag");
    assert.match(tag, /^W\/"[^"]+"$/u);
    const headers = {"If-None-Match": `"other", ${tag}`};
    for (const method of ["GET", "HEAD"]) {
        const response = await fetch(endpoint, {method, headers});
        assert.equal(response.status, 304);
        assert.equal(response.headers.get("etag"), tag);
        assert.equal(await response.text(), "");
    }
    await writeFile(file, "updated");
    const updated = await fetch(endpoint, {headers});
    assert.equal(updated.status, 200);
    assert.notEqual(updated.headers.get("etag"), tag);
    assert.equal(await updated.text(), "updated");
    await rm(file);
    assert.equal((await fetch(endpoint, {headers})).status, 404);
});

test("本机服务核对 Host、端口、Origin 并隐藏私有文件与构建备份", async (t) => {
    const directory = await temporaryDirectory(t);
    const {port, url} = await startServer(t, directory);
    const status = `${url}/api/tools/status`;
    for (const host of ["example.invalid", "localhost:0"]) {
        const response = await new Promise((resolve, reject) => {
            http.get(status, {headers: {host}}, resolve).on("error", reject);
        });
        assert.equal(response.statusCode, 403);
        let body = "";
        for await (const chunk of response) {
            body += chunk;
        }
        assert.equal(JSON.parse(body).code, "FORBIDDEN_HOST");
    }
    const wrongOrigin = await fetch(status, {headers: {Origin: `http://localhost:${port}`}});
    assert.equal(wrongOrigin.status, 403);
    assert.equal((await wrongOrigin.json()).code, "FORBIDDEN_ORIGIN");
    const sameOrigin = await fetch(status, {headers: {Origin: url}});
    assert.equal(sameOrigin.status, 200);
    assert.equal(sameOrigin.headers.get("x-frame-options"), "SAMEORIGIN");
    for (const file of [".env.local", "local.env", ".venv/config", ".git/config", ".whalgebra-build-test/previous/index.html"]) {
        await mkdir(path.dirname(path.join(directory, file)), {recursive: true});
        await writeFile(path.join(directory, file), "private");
        assert.equal((await fetch(`${url}/${file}`)).status, 404);
    }
    const invalid = await fetch(`${url}/invalid%zz`);
    assert.equal(invalid.status, 400);
});

test("工具 API 拒绝未知字段、控制字符、无效 UTF-8 与私有目录", async (t) => {
    const workspace = await projectTemporaryDirectory(t, "server-validation-");
    const {url} = await startServer(t, workspace);
    const endpoint = `${url}/api/tools/reverse-build`;
    const outputDir = path.join(workspace, "out");
    for (const [input, code] of [
        [{outputDir, force: true, outptDir: "tmp/typo"}, "INVALID_ARGUMENT"],
        [{outputDir, inputFile: "invalid\0.html"}, "INVALID_ARGUMENT"],
        [{outputDir, inputFile: ".git/config"}, "PATH_NOT_ALLOWED"],
        [{outputDir: path.join(workspace, ".whalgebra-build-old", "previous")}, "PATH_NOT_ALLOWED"]
    ]) {
        const response = await postJson(endpoint, input);
        assert.equal(response.status, 400);
        assert.equal((await response.json()).code, code);
    }
    const invalid = await fetch(endpoint, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: Buffer.concat([Buffer.from('{"inputFile":"'), Buffer.from([0xff]), Buffer.from('"}')])
    });
    assert.equal((await invalid.json()).code, "INVALID_JSON");
    const options = await fetch(endpoint, {method: "OPTIONS"});
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("allow"), "POST, OPTIONS");
});

test("Web SVG 任务从 JSON 请求到发布产物并通过静态服务预览", async (t) => {
    const directory = await projectTemporaryDirectory(t, "server-svg-");
    const {url} = await startServer(t, directory);
    const inputDir = path.join(directory, "input");
    await mkdir(inputDir);
    await writeFile(path.join(inputDir, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>');
    const payload = {inputDir, outputDir: path.join(directory, "css"), tempDir: path.join(directory, "svg")};
    const response = await postJson(`${url}/api/tools/svg-compressor`, payload, {Origin: url});
    assert.equal(response.status, 200);
    const {ok, result, logs} = await response.json();
    assert.equal(ok, true);
    assert.equal(result.successCount, 1);
    assert.ok(logs.length > 0);
    const css = await (await fetch(`${url}/css/icons.css`)).text();
    const svg = await fetch(`${url}/svg/icon.svg`);
    assert.match(svg.headers.get("content-security-policy"), /script-src 'none'/u);
    const data = Buffer.from(css.match(/base64,([^)]+)/u)[1], "base64").toString();
    assert.equal(await svg.text(), data);
});

test("占用输出时返回 409，释放后能重试且不会自动覆盖", async (t) => {
    const workspace = await projectTemporaryDirectory(t, "server-busy-");
    const {url} = await startServer(t, workspace);
    const inputFile = path.join(workspace, "single.html");
    const outputDir = path.join(workspace, "preview");
    await writeFile(inputFile, "<script>1</script>");
    const endpoint = `${url}/api/tools/reverse-build`;
    const build = (force) => postJson(endpoint, {inputFile, outputDir, force});
    await mkdir(outputDir);
    await withStagedDirectories([outputDir], {force: true}, async ([stage]) => {
        await writeFile(path.join(stage, "old"), "保留");
        for (const force of [true, false]) {
            const conflict = await build(force);
            assert.equal(conflict.status, 409);
            assert.equal((await conflict.json()).code, "OUTPUT_BUSY");
        }
    });
    const existing = await build(false);
    assert.equal(existing.status, 409);
    assert.equal((await existing.json()).code, "OUTPUT_EXISTS");
    assert.equal(await readFile(path.join(outputDir, "old"), "utf8"), "保留");
    assert.equal((await build(true)).status, 200);
    assert.match(await readFile(path.join(outputDir, "index.html"), "utf8"), /extracted_/u);
});

test("限制并发工具请求期间仍可探活，正文失败后释放配额", {timeout: 10_000}, async (t) => {
    const {server, url} = await startServer(t, await temporaryDirectory(t));
    const endpoint = `${url}/api/tools/reverse-build`;
    const pending = [];
    // 先只写部分正文，等服务端收到请求后再检查上限，不依赖工具运行耗时。
    try {
        for (let index = 0; index < 4; index += 1) {
            const received = once(server, "request");
            const request = http.request(endpoint, {method: "POST", headers: {"Content-Type": "application/json"}});
            pending.push(request);
            request.write("{");
            await received;
        }
        const busy = await postJson(endpoint, null);
        assert.equal(busy.status, 503);
        assert.equal((await busy.json()).code, "TOOLS_BUSY");
        assert.equal((await fetch(`${url}/api/tools/status`)).status, 200);
    } finally {
        await Promise.all(pending.map(async (request) => {
            const response = once(request, "response");
            request.end();
            const [result] = await response;
            result.resume();
            assert.equal(result.statusCode, 400);
        }));
    }
    const next = await postJson(endpoint, null);
    assert.equal(next.status, 400);
    assert.equal((await next.json()).code, "INVALID_ARGUMENT");
});
