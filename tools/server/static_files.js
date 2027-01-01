import {open, realpath, stat} from "node:fs/promises";
import path from "node:path";
import {pipeline} from "node:stream/promises";
import {canServe, isProjectRoot} from "./access_policy.js";
import {readReleases} from "./releases.js";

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

export function sendText(response, statusCode, body) {
    response.statusCode = statusCode;
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end(body);
}

function validateFont(request, response, info) {
    // 浏览器每次复用前都要验证。句柄元数据也能区分同名、同大小的替换文件。
    const tag = `"${info.ino}-${info.size}-${info.mtimeNs}-${info.ctimeNs}"`;
    response.setHeader("ETag", `W/${tag}`);
    response.setHeader("Cache-Control", "private, no-cache");
    response.removeHeader("Pragma");
    response.removeHeader("Expires");
    const condition = request.headers["if-none-match"];
    return condition && (condition.trim() === "*" ||
        condition.split(",").some((candidate) => candidate.trim().replace(/^W\//u, "") === tag));
}

async function sendFile(request, response, rootDirectory, {pathname, search}, lanPreview, releaseOnly) {
    const allowed = (target) => canServe(rootDirectory, target, lanPreview, releaseOnly);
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
        // 入口仍须是普通文件，避免打开管道等特殊文件时阻塞。
        fileStat = await stat(filePath);
    }

    if (!fileStat.isFile()) {
        sendText(response, 404, "404 - File not found");
        return;
    }
    const file = await open(filePath, "r");
    try {
        // 构建可能同时替换文件，响应长度和内容从同一个文件句柄读取。
        const info = await file.stat({bigint: true});
        if (!info.isFile()) {
            sendText(response, 404, "404 - File not found");
            return;
        }
        const extension = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES.get(extension) || "application/octet-stream";
        if (contentType.startsWith("font/") && validateFont(request, response, info)) {
            response.writeHead(304).end();
            return;
        }
        if (extension === ".svg") {
            response.setHeader("Content-Security-Policy", "sandbox; script-src 'none'; object-src 'none'");
        }
        response.setHeader("Content-Type", contentType);
        response.setHeader("Content-Length", info.size.toString());
        if (request.method === "HEAD" || info.size === 0n) {
            response.end();
        } else {
            // 发送期间文件可能追加内容，不能超出当前响应声明的长度。
            await pipeline(file.createReadStream({end: Number(info.size) - 1}), response);
        }
    } finally {
        await file.close();
    }
}

export async function serveStatic(request, response, rootDirectory, url, lanPreview, releaseOnly = false) {
    if (request.method === "OPTIONS") {
        response.setHeader("Allow", "GET, HEAD, OPTIONS");
        response.writeHead(204).end();
    } else if (request.method !== "GET" && request.method !== "HEAD") {
        response.setHeader("Allow", "GET, HEAD, OPTIONS");
        sendText(response, 405, "405 - Method not allowed");
    } else if (url.pathname === "/api/releases" && isProjectRoot(rootDirectory)) {
        const releases = await readReleases(rootDirectory, {releaseOnly});
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.end(JSON.stringify({ok: true, ...releases}));
    } else {
        await sendFile(request, response, rootDirectory, url, lanPreview, releaseOnly);
    }
}
