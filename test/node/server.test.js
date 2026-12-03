import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import {createRequestHandler, createServer, parseArguments} from "../../tools/server/run_server.js";
import {PROJECT_ROOT, temporaryDirectory} from "./helpers/temp_directory.js";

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
    const {server, port} = await createServer(directory, 0, false, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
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
    const {server, port} = await createServer(directory, 0, false, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));

    const response = await fetch(`http://127.0.0.1:${port}/api/tools/status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {ok: true});
    assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("局域网模式只开放工作台、计算器和预览资源，禁用工具 API", async (t) => {
    const {server, port} = await createServer(PROJECT_ROOT, 0, true, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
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
    await writeFile(path.join(externalDirectory, "index.html"), "fixture", "utf8");
    await symlink(externalDirectory, path.join(directory, "external"), "junction");
    const {server, port} = await createServer(directory, 0, true, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const baseUrl = `http://127.0.0.1:${port}`;

    assert.equal(await (await fetch(`${baseUrl}/`)).text(), "preview");
    for (const pathname of ["/.private.txt", "/external/", "/external/index.html"]) {
        assert.equal((await fetch(`${baseUrl}${pathname}`, {method: "HEAD"})).status, 404, pathname);
    }
});

test("工具 API 拒绝跨源和非 JSON 请求", async (t) => {
    const directory = await temporaryDirectory(t);
    const {server, port} = await createServer(directory, 0, false, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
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
    const {server, port} = await createServer(directory, 0, false, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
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
    const {server, port} = await createServer(directory, 0, false, () => {
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));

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
        assert.throws(() => parseArguments(["--port", value]), /参数|端口/u);
    }
    assert.throws(() => parseArguments(["--dir", "--log"]), /缺少参数/u);
    assert.equal(parseArguments(["--port", "0"]).port, 0);
    assert.equal(parseArguments(["--port", "65535"]).port, 65535);
    const file = path.join(await temporaryDirectory(t), "file");
    await writeFile(file, "");
    await assert.rejects(createServer(file, 0, false), /不是目录/u);
});

test("工具接口分别报告路由、方法、请求大小和字段错误", async (t) => {
    const {server, port} = await createServer(await temporaryDirectory(t), 0, false, () => {});
    t.after(() => new Promise((resolve) => server.close(resolve)));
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

test("Web 工具的目录检查包含实际父目录，拒绝链接到允许范围外的目标", async (t) => {
    const workspace = await projectTemporaryDirectory(t, "server-link-");
    const external = await temporaryDirectory(t);
    await symlink(external, path.join(workspace, "linked"), "junction");
    const {server, port} = await createServer(workspace, 0, false, () => {});
    t.after(() => new Promise((resolve) => server.close(resolve)));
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
        const preview = http.createServer(createRequestHandler(path.join(workspace, "linked"), () => {}, {lanPreview}));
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
