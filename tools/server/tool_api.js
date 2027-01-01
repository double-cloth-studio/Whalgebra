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
        [PROJECT_ROOT], "Select a public input file inside the project.");
    const outputDir = resolveWebToolPath(body.outputDir, REVERSE_CONFIG.DEFAULT_OUTPUT_DIR,
        [REVERSE_CONFIG.DEFAULT_OUTPUT_DIR, TMP], "Select src, a subdirectory of src, or a dedicated subdirectory of tmp.");
    return reverseBuild({inputFile, outputDir, noDedent: body.noDedent, force: body.force, logger});
}

async function runSvgCompressor(body, logger) {
    const {compressSvg} = await import("../cli/svg_compressor.js");
    const svgPath = (key) => resolveWebToolPath(body[key], SVG_CONFIG[key], [TMP], "SVG paths must be inside tmp.");
    const paths = {inputDir: svgPath("inputDir"), outputDir: svgPath("outputDir"), tempDir: svgPath("tempDir")};
    return compressSvg({...paths, logger, colors: false});
}

function isJsonRequest(request) {
    const contentType = request.headers["content-type"];
    return typeof contentType === "string" && contentType.toLowerCase().split(";")[0].trim() === "application/json";
}

async function readJson(request) {
    if (Number(request.headers["content-length"]) > MAX_BODY_BYTES) {
        request.resume();
        throw bodyTooLarge();
    }
    const chunks = [];
    let size = 0;
    // 超限时继续排空请求流，让客户端能收到完整的 413 响应。
    for await (const chunk of request.iterator({destroyOnReturn: false})) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
            request.resume();
            throw bodyTooLarge();
        }
        chunks.push(chunk);
    }

    let body;
    try {
        body = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(Buffer.concat(chunks, size)));
    } catch {
        const error = new Error("Invalid JSON body.");
        error.code = "INVALID_JSON";
        throw error;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        throw invalidArgument("Expected a JSON object.");
    }
    return body;
}

function bodyTooLarge() {
    return Object.assign(new Error("Request body exceeds 1 MiB."), {code: "BODY_TOO_LARGE"});
}

export function createToolHandler({lanPreview}) {
    let active = 0;
    return async (request, response, pathname, localHost) => {
        if (lanPreview) {
            return fail(response, 403, "TOOLS_DISABLED_IN_LAN", "Tools are disabled in LAN mode.");
        }
        if (!localHost) {
            return fail(response, 403, "FORBIDDEN_HOST", "Tools require a local host.");
        }
        if (!isSameOrigin(request)) {
            return fail(response, 403, "FORBIDDEN_ORIGIN", "Tools require a same-origin request.");
        }
        const route = routes.get(pathname);
        if (!route) {
            return fail(response, 404, "NOT_FOUND", "Unknown tool endpoint.");
        }
        if (request.method !== route.method) {
            response.setHeader("Allow", `${route.method}, OPTIONS`);
            if (request.method === "OPTIONS") {
                response.writeHead(204).end();
                return;
            }
            return fail(response, 405, "METHOD_NOT_ALLOWED", "Method not allowed.");
        }
        if (route.method === "GET") {
            return sendJson(response, 200, {ok: true});
        }
        if (!isJsonRequest(request)) {
            return fail(response, 415, "UNSUPPORTED_MEDIA_TYPE", "Expected application/json.");
        }
        if (active >= MAX_ACTIVE_REQUESTS) {
            return fail(response, 503, "TOOLS_BUSY", "Tools are busy. Try again later.");
        }

        const logs = [];
        active += 1;
        try {
            const body = await readJson(request);
            // 写路径拼错时不能静默采用默认目录，尤其是同时传入 force 的请求。
            if (Object.keys(body).some((key) => !route.fields.includes(key))) {
                throw invalidArgument(`Allowed fields: ${route.fields.join(", ")}.`);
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
