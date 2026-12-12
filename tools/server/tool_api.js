import path from "node:path";
import {PROJECT_ROOT} from "../shared/filesystem.js";
import {REVERSE_CONFIG, SVG_CONFIG} from "../shared/tool_config.js";
import {isSameOrigin, resolveWebToolPath} from "./access_policy.js";

const TMP = path.join(PROJECT_ROOT, "tmp");
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_ACTIVE_REQUESTS = 4;

const routes = new Map([
    ["/api/tools/status", {method: "GET"}],
    ["/api/tools/reverse-build", {
        method: "POST",
        fields: ["inputFile", "outputDir", "noDedent", "force"],
        run: runReverseBuild
    }],
    ["/api/tools/svg-compressor", {
        method: "POST",
        fields: ["inputDir", "outputDir", "tempDir"],
        run: runSvgCompressor
    }]
]);

function sendJson(response, statusCode, body) {
    response.statusCode = statusCode;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify(body));
}

function fail(response, status, code, error, logs) {
    sendJson(response, status, {ok: false, code, error, logs});
}

function invalidArgument(message) {
    return Object.assign(new Error(message), {code: "INVALID_ARGUMENT"});
}

async function runReverseBuild(body, logger) {
    const {reverseBuild} = await import("../cli/reverse_build.js");
    const inputFile = resolveWebToolPath(body.inputFile, REVERSE_CONFIG.DEFAULT_INPUT_FILE,
        [PROJECT_ROOT], "Web 逆向构建输入文件必须位于项目内的公开路径。");
    const outputDir = resolveWebToolPath(body.outputDir, REVERSE_CONFIG.DEFAULT_OUTPUT_DIR,
        [REVERSE_CONFIG.DEFAULT_OUTPUT_DIR, TMP], "Web 逆向构建只能输出到 src、其子目录或 tmp 下的专用子目录。");
    return reverseBuild({inputFile, outputDir, noDedent: body.noDedent, force: body.force, logger});
}

async function runSvgCompressor(body, logger) {
    const {compressSvg} = await import("../cli/svg_compressor.js");
    const svgPath = (key) => resolveWebToolPath(body[key], SVG_CONFIG[key], [TMP], "Web SVG 工具路径必须位于 tmp 目录内。");
    const paths = {inputDir: svgPath("inputDir"), outputDir: svgPath("outputDir"), tempDir: svgPath("tempDir")};
    return compressSvg({...paths, logger, colors: false});
}

function isJsonRequest(request) {
    const contentType = request.headers["content-type"];
    return typeof contentType === "string" && contentType.toLowerCase().split(";")[0].trim() === "application/json";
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
        body = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(Buffer.concat(chunks, size)));
    } catch {
        const error = new Error("请求体不是有效 JSON。");
        error.code = "INVALID_JSON";
        throw error;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        throw invalidArgument("请求体必须是 JSON 对象。");
    }
    return body;
}

export function createToolHandler({lanPreview}) {
    let active = 0;
    return async (request, response, pathname, localHost) => {
        if (lanPreview) {
            return fail(response, 403, "TOOLS_DISABLED_IN_LAN", "局域网预览模式已禁用工具 API。");
        }
        if (!localHost) {
            return fail(response, 403, "FORBIDDEN_HOST", "工具 API 仅接受本机地址。");
        }
        if (!isSameOrigin(request)) {
            return fail(response, 403, "FORBIDDEN_ORIGIN", "工具 API 只允许同源页面调用。");
        }
        const route = routes.get(pathname);
        if (!route) {
            return fail(response, 404, "NOT_FOUND", "工具接口不存在。");
        }
        if (request.method !== route.method) {
            response.setHeader("Allow", `${route.method}, OPTIONS`);
            if (request.method === "OPTIONS") {
                response.writeHead(204).end();
                return;
            }
            return fail(response, 405, "METHOD_NOT_ALLOWED", "工具接口不支持此请求方法。");
        }
        if (route.method === "GET") {
            return sendJson(response, 200, {ok: true});
        }
        if (!isJsonRequest(request)) {
            return fail(response, 415, "UNSUPPORTED_MEDIA_TYPE", "工具 API 只接受 application/json 请求。");
        }
        if (active >= MAX_ACTIVE_REQUESTS) {
            return fail(response, 503, "TOOLS_BUSY", "工具服务繁忙，请稍后重试。");
        }

        const logs = [];
        active += 1;
        try {
            const body = await readJson(request);
            // 写路径拼错时不能静默采用默认目录，尤其是同时传入 force 的请求。
            if (Object.keys(body).some((key) => !route.fields.includes(key))) {
                throw invalidArgument(`只允许字段 ${route.fields.join("、")}。`);
            }
            const result = await route.run(body, (message) => logs.push(String(message)));
            sendJson(response, 200, {ok: true, result, logs});
        } catch (error) {
            if (response.destroyed) {
                return;
            }
            const status = {OUTPUT_EXISTS: 409, OUTPUT_BUSY: 409, BODY_TOO_LARGE: 413}[error.code] ?? 400;
            fail(response, status, error.code || "TOOL_ERROR", error.message, logs);
        } finally {
            active -= 1;
        }
    };
}
