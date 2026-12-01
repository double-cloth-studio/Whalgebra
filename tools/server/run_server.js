import {open, realpath, stat} from "node:fs/promises";
import http from "node:http";
import {networkInterfaces} from "node:os";
import path from "node:path";
import process from "node:process";
import {spawn} from "node:child_process";
import {pipeline} from "node:stream/promises";
import {fileURLToPath} from "node:url";
import {compressSvg, CONFIG as SVG_CONFIG} from "../cli/svg_compressor.js";
import {GLOBAL_CONFIG as REVERSE_CONFIG, reverseBuild} from "../cli/reverse_build.js";
import {isSameOrAncestor, PROJECT_ROOT, resolvePhysicalPath, resolveProjectPath} from "../shared/filesystem.js";

export const SERVER_CONFIG = Object.freeze({
    DEFAULT_PORT: 8000,
    MAX_PORT_RETRIES: 1000,
    DEFAULT_DIR: PROJECT_ROOT,
    DEFAULT_OPEN: false,
    DEFAULT_LOG: false
});

const NOOP_LOGGER = () => {
};

const LAN_PREVIEW_DIRECTORIES = ["assets", "src", "test/web", "test/browser", "test/cases", "tools/web"];
const LAN_PREVIEW_FILES = new Set(["", "index.html", "dist/Whalgebra.html"]);
const TOOL_METHODS = new Map([
    ["/api/tools/status", "GET"],
    ["/api/tools/reverse-build", "POST"],
    ["/api/tools/svg-compressor", "POST"]
]);
const MAX_BODY_BYTES = 1024 * 1024;
const PHYSICAL_PROJECT_ROOT = resolvePhysicalPath(PROJECT_ROOT);

const MIME_TYPES = new Map([
    [".html", "text/html; charset=utf-8"],
    [".css", "text/css; charset=utf-8"],
    [".js", "text/javascript; charset=utf-8"],
    [".json", "application/json; charset=utf-8"],
    [".svg", "image/svg+xml"],
    [".png", "image/png"],
    [".ico", "image/x-icon"],
    [".ttf", "font/ttf"],
    [".otf", "font/otf"],
    [".woff", "font/woff"],
    [".woff2", "font/woff2"],
    [".eot", "application/vnd.ms-fontobject"],
    [".zip", "application/zip"],
    [".apk", "application/vnd.android.package-archive"],
    [".exe", "application/vnd.microsoft.portable-executable"],
    [".txt", "text/plain; charset=utf-8"]
]);

function setCommonHeaders(response) {
    response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    response.setHeader("Pragma", "no-cache");
    response.setHeader("Expires", "0");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
}

function sendJson(response, statusCode, body) {
    response.statusCode = statusCode;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify(body));
}

function sendText(response, statusCode, body) {
    response.statusCode = statusCode;
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end(body);
}

function isLanPreviewPath(rootDirectory, filePath) {
    if (!isSameOrAncestor(rootDirectory, filePath)) {
        return false;
    }
    const segments = path.relative(rootDirectory, filePath).split(path.sep);
    if (segments.some((segment) => segment.startsWith("."))) {
        return false;
    }
    if (path.relative(PHYSICAL_PROJECT_ROOT, rootDirectory) !== "") {
        return true;
    }
    const relative = segments.join("/");
    return LAN_PREVIEW_FILES.has(relative) || LAN_PREVIEW_DIRECTORIES.some((directory) =>
        relative === directory || relative.startsWith(`${directory}/`));
}

function resolveWebToolPath(value, fallback, allowedDirectories, message) {
    if (value !== undefined && (typeof value !== "string" || !value.trim())) {
        throw Object.assign(new Error("路径字段必须是非空字符串。"), {code: "INVALID_ARGUMENT"});
    }
    const resolvedPath = resolveProjectPath(value, fallback);
    const physicalPath = resolvePhysicalPath(resolvedPath);
    if (!allowedDirectories.some((directory) => isSameOrAncestor(directory, resolvedPath)
        && isSameOrAncestor(path.resolve(PHYSICAL_PROJECT_ROOT, path.relative(PROJECT_ROOT, directory)), physicalPath))) {
        throw Object.assign(new Error(message), {code: "PATH_NOT_ALLOWED"});
    }
    return resolvedPath;
}

function isJsonRequest(request) {
    const contentType = request.headers["content-type"];
    return typeof contentType === "string" && contentType.toLowerCase().split(";")[0].trim() === "application/json";
}

function getRequestOrigin(request) {
    const host = request.headers.host;
    return host ? `http://${host}` : null;
}

function isAllowedApiOrigin(request) {
    const origin = request.headers.origin;
    return !origin || origin === getRequestOrigin(request);
}

async function readJson(request) {
    const chunks = [];
    let size = 0;
    // 超限时继续排空请求流，让客户端能收到完整的 413 响应。
    for await (const chunk of request.iterator({destroyOnReturn: false})) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
            request.resume();
            throw Object.assign(new Error("请求体不能超过 1 MiB。"), {code: "BODY_TOO_LARGE"});
        }
        chunks.push(chunk);
    }

    let body;
    try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        const error = new Error("请求体不是有效 JSON。");
        error.code = "INVALID_JSON";
        throw error;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        throw Object.assign(new Error("请求体必须是 JSON 对象。"), {code: "INVALID_ARGUMENT"});
    }
    return body;
}

async function handleToolApi(request, response, pathname) {
    const method = TOOL_METHODS.get(pathname);
    if (!method) {
        sendJson(response, 404, {ok: false, code: "NOT_FOUND", error: "工具接口不存在。"});
        return;
    }
    if (request.method !== method) {
        response.setHeader("Allow", `${method}, OPTIONS`);
        if (request.method === "OPTIONS") {
            response.writeHead(204).end();
        } else {
            sendJson(response, 405, {ok: false, code: "METHOD_NOT_ALLOWED", error: "工具接口不支持此请求方法。"});
        }
        return;
    }
    if (method === "GET") {
        sendJson(response, 200, {ok: true});
        return;
    }

    if (!isAllowedApiOrigin(request)) {
        sendJson(response, 403, {ok: false, code: "FORBIDDEN_ORIGIN", error: "工具 API 只允许同源页面调用。"});
        return;
    }
    if (!isJsonRequest(request)) {
        sendJson(response, 415, {ok: false, code: "UNSUPPORTED_MEDIA_TYPE", error: "工具 API 只接受 application/json 请求。"});
        return;
    }

    const logs = [];
    const logger = (message) => logs.push(String(message));
    const tmpDirectory = path.join(PROJECT_ROOT, "tmp");
    const reverseBuildOutputDirectories = [REVERSE_CONFIG.DEFAULT_OUTPUT_DIR, tmpDirectory];

    try {
        const body = await readJson(request);
        if (pathname === "/api/tools/reverse-build") {
            for (const key of ["force", "noDedent"]) {
                if (Object.hasOwn(body, key) && typeof body[key] !== "boolean") {
                    throw Object.assign(new Error(`${key} 必须是布尔值。`), {code: "INVALID_ARGUMENT"});
                }
            }
            const result = await reverseBuild({
                inputFile: resolveWebToolPath(body.inputFile, REVERSE_CONFIG.DEFAULT_INPUT_FILE,
                    [PROJECT_ROOT], "Web 逆向构建输入文件必须位于项目目录内。"),
                outputDir: resolveWebToolPath(
                    body.outputDir,
                    REVERSE_CONFIG.DEFAULT_OUTPUT_DIR,
                    reverseBuildOutputDirectories,
                    "Web 逆向构建只能输出到 src 或 tmp 目录。"
                ),
                noDedent: body.noDedent,
                force: body.force,
                logger
            });
            sendJson(response, 200, {ok: true, result, logs});
            return;
        }

        const svgPath = (key) => resolveWebToolPath(body[key], SVG_CONFIG[key], [tmpDirectory], "Web SVG 工具路径必须位于 tmp 目录内。");
        const result = await compressSvg({
            inputDir: svgPath("inputDir"),
            outputDir: svgPath("outputDir"),
            tempDir: svgPath("tempDir"),
            logger,
            colors: false
        });
        sendJson(response, 200, {ok: true, result, logs});
    } catch (error) {
        const statusCode = {OUTPUT_EXISTS: 409, BODY_TOO_LARGE: 413}[error.code] ?? 400;
        sendJson(response, statusCode, {ok: false, code: error.code || "TOOL_ERROR", error: error.message, logs});
    }
}

async function serveStatic(request, response, rootDirectory, {pathname, search}, lanPreview) {
    const allowed = (target) => lanPreview ? isLanPreviewPath(rootDirectory, target) : isSameOrAncestor(rootDirectory, target);
    const relativePath = decodeURIComponent(pathname).replace(/^[/\\]+/u, "");
    let filePath = path.resolve(rootDirectory, relativePath);
    if (!allowed(filePath)) {
        sendText(response, 404, "404 - File not found");
        return;
    }
    filePath = await realpath(filePath);
    if (!allowed(filePath)) {
        sendText(response, 404, "404 - File not found");
        return;
    }
    let fileStat = await stat(filePath);
    if (fileStat.isDirectory()) {
        if (!pathname.endsWith("/")) {
            response.statusCode = 301;
            response.setHeader("Location", `${pathname.replace(/^\/+/, "/")}/${search}`);
            response.end();
            return;
        }
        try {
            filePath = await realpath(path.join(filePath, "index.html"));
        } catch (error) {
            if (error.code !== "ENOENT") {
                throw error;
            }
            sendText(response, 403, "403 - Forbidden");
            return;
        }
        if (!allowed(filePath)) {
            sendText(response, 404, "404 - File not found");
            return;
        }
        fileStat = await stat(filePath);
    }

    if (!fileStat.isFile()) {
        sendText(response, 404, "404 - File not found");
        return;
    }
    const file = await open(filePath, "r");
    try {
        // 构建可能同时替换文件，响应长度和内容从同一个文件句柄读取。
        const info = await file.stat();
        if (!info.isFile()) {
            sendText(response, 404, "404 - File not found");
            return;
        }
        response.setHeader("Content-Type", MIME_TYPES.get(path.extname(filePath).toLowerCase()) || "application/octet-stream");
        response.setHeader("Content-Length", info.size);
        if (request.method === "HEAD") {
            response.end();
        } else {
            await pipeline(file.createReadStream(), response);
        }
    } finally {
        await file.close();
    }
}

export function createRequestHandler(directory, logger = console.log, {lanPreview = false} = {}) {
    const rootDirectory = resolvePhysicalPath(directory);
    return async (request, response) => {
        setCommonHeaders(response);
        try {
            const requestUrl = new URL(request.url, "http://localhost");
            logger(`[${new Date().toLocaleString()}] ${request.method} ${requestUrl.pathname}`);

            if (requestUrl.pathname.startsWith("/api/tools/")) {
                if (lanPreview) {
                    sendJson(response, 403, {ok: false, code: "TOOLS_DISABLED_IN_LAN", error: "局域网预览模式已禁用工具 API。"});
                } else {
                    await handleToolApi(request, response, requestUrl.pathname);
                }
                return;
            }
            if (request.method === "OPTIONS") {
                response.statusCode = 204;
                response.setHeader("Allow", "GET, HEAD, OPTIONS");
                response.end();
                return;
            }
            if (request.method !== "GET" && request.method !== "HEAD") {
                response.setHeader("Allow", "GET, HEAD, OPTIONS");
                sendText(response, 405, "405 - Method not allowed");
                return;
            }
            await serveStatic(request, response, rootDirectory, requestUrl, lanPreview);
        } catch (error) {
            if (!response.headersSent && !response.destroyed) {
                response.removeHeader("Content-Length");
                if (error.code === "ENOENT" || error.code === "ENOTDIR") {
                    sendText(response, 404, "404 - File not found");
                } else if (error.code === "EACCES" || error.code === "EPERM") {
                    sendText(response, 403, "403 - Forbidden");
                } else if (error instanceof URIError || error.code === "ERR_INVALID_URL" || error.code === "ERR_INVALID_ARG_VALUE") {
                    sendText(response, 400, "400 - Bad request");
                } else {
                    logger(error.message);
                    sendText(response, 500, "500 - Read error");
                }
            } else {
                response.destroy();
            }
        }
    };
}

function listen(server, port, host) {
    return new Promise((resolve, reject) => {
        const onError = (error) => reject(error);
        server.once("error", onError);
        server.listen(port, host, () => {
            server.off("error", onError);
            resolve();
        });
    });
}

export async function createServer(targetDirectory, startPort, bindAll, logger = console.log) {
    if (!Number.isInteger(startPort) || startPort < 0 || startPort > 65535) {
        throw new Error("端口必须是 0 到 65535 之间的整数。");
    }
    const rootDirectory = await realpath(targetDirectory);
    if (!(await stat(rootDirectory)).isDirectory()) {
        throw new Error(`静态服务目录不是目录：${targetDirectory}`);
    }
    const host = bindAll ? "0.0.0.0" : "127.0.0.1";
    const lastPort = Math.min(65535, startPort + SERVER_CONFIG.MAX_PORT_RETRIES - 1);
    for (let port = startPort; port <= lastPort; port += 1) {
        const server = http.createServer(createRequestHandler(rootDirectory, logger, {lanPreview: bindAll}));
        try {
            await listen(server, port, host);
            const actualPort = server.address().port;
            return {server, port: actualPort, host};
        } catch (error) {
            server.close();
            if (error.code !== "EADDRINUSE" && error.code !== "EACCES") {
                throw error;
            }
        }
    }
    throw new Error(`无法在 ${startPort} - ${lastPort} 范围内找到可用端口。`);
}

export function getLocalIp() {
    for (const interfaces of Object.values(networkInterfaces())) {
        for (const item of interfaces || []) {
            if (item.family === "IPv4" && !item.internal) {
                return item.address;
            }
        }
    }
    return "127.0.0.1";
}

function openBrowser(url) {
    const commands = {
        win32: ["cmd", ["/c", "start", "", url]],
        darwin: ["open", [url]],
        linux: ["xdg-open", [url]]
    };
    const command = commands[process.platform];
    if (!command) {
        return;
    }
    const child = spawn(command[0], command[1], {detached: true, stdio: "ignore", windowsHide: true});
    child.once("error", () => console.warn(`未能自动打开浏览器，请手动访问 ${url}`));
    child.unref();
}

function printHelp() {
    console.log(`Node.js 静态文件服务器
支持：并发请求、禁用缓存、开发工具 API。

用法:
  node tools/server/run_server.js [选项]

选项:
  --dir <PATH>   指定服务目录（默认：项目根目录）
  --port <PORT>  指定起始端口（默认：8000）
  --lan          监听 0.0.0.0，仅提供静态预览，禁用工具 API
  --local        仅监听 127.0.0.1（默认）
  --open         启动后自动打开浏览器
  --no-open      启动后不自动打开浏览器（默认）
  --log          输出 HTTP 访问日志
  --no-log       不输出 HTTP 访问日志（默认）
  -h, --help     显示帮助`);
}

export function parseArguments(argv) {
    const options = {
        directory: SERVER_CONFIG.DEFAULT_DIR,
        port: SERVER_CONFIG.DEFAULT_PORT,
        lan: false,
        open: SERVER_CONFIG.DEFAULT_OPEN,
        log: SERVER_CONFIG.DEFAULT_LOG
    };
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === "-h" || argument === "--help") {
            options.help = true;
        } else if (argument === "--lan") {
            options.lan = true;
        } else if (argument === "--local") {
            options.lan = false;
        } else if (argument === "--open") {
            options.open = true;
        } else if (argument === "--no-open") {
            options.open = false;
        } else if (argument === "--log") {
            options.log = true;
        } else if (argument === "--no-log") {
            options.log = false;
        } else if (argument === "--dir" || argument === "--port") {
            const value = argv[index + 1];
            if (!value?.trim() || value.startsWith("-")) {
                throw new Error(`${argument} 缺少参数。`);
            }
            index += 1;
            if (argument === "--dir") {
                options.directory = path.resolve(value);
            } else {
                options.port = /^\d+$/u.test(value) ? Number(value) : NaN;
            }
        } else {
            throw new Error(`未知参数: ${argument}`);
        }
    }
    if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
        throw new Error("端口必须是 0 到 65535 之间的整数。");
    }
    return options;
}

async function runCli() {
    const options = parseArguments(process.argv.slice(2));
    if (options.help) {
        printHelp();
        return;
    }
    const logger = options.log ? console.log : NOOP_LOGGER;
    const {server, port} = await createServer(options.directory, options.port, options.lan, logger);
    const localhostUrl = `http://localhost:${port}`;
    console.log("=".repeat(60));
    console.log("服务器已启动");
    console.log(`根目录: ${options.directory}`);
    console.log("-".repeat(60));
    console.log(`本机访问: ${localhostUrl}`);
    if (options.lan) {
        console.log(`局域网访问: http://${getLocalIp()}:${port}`);
    } else {
        console.log("局域网访问: 未开启（需要时使用 --lan）");
    }
    console.log("-".repeat(60));
    console.log("提示: 修改文件后刷新即生效。按 Ctrl+C 停止。");
    console.log("=".repeat(60));

    if (options.open) {
        setTimeout(() => openBrowser(localhostUrl), 500);
    }
    process.once("SIGINT", () => {
        console.log("\n正在停止服务器...");
        server.close(() => {
            console.log("服务器已关闭。");
            process.exit(0);
        });
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli().catch((error) => {
        console.error(`发生错误: ${error.message}`);
        process.exitCode = 1;
    });
}
