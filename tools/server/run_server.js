import {realpath, stat} from "node:fs/promises";
import http from "node:http";
import {networkInterfaces} from "node:os";
import path from "node:path";
import process from "node:process";
import {spawn} from "node:child_process";
import {isEntryPoint, PROJECT_ROOT, resolvePhysicalPath} from "../shared/filesystem.js";
import {isLocalHost} from "./access_policy.js";
import {sendText, serveStatic} from "./static_files.js";
import {createToolHandler} from "./tool_api.js";

export const SERVER_CONFIG = Object.freeze({
    DEFAULT_PORT: 8000,
    MAX_PORT_RETRIES: 1000,
    HEADERS_TIMEOUT_MS: 15_000,
    REQUEST_TIMEOUT_MS: 30_000,
    DEFAULT_DIR: PROJECT_ROOT,
    DEFAULT_OPEN: false,
    DEFAULT_LOG: false
});

const NOOP_LOGGER = () => {
};

function setCommonHeaders(response) {
    response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    response.setHeader("Pragma", "no-cache");
    response.setHeader("Expires", "0");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    response.setHeader("X-Frame-Options", "SAMEORIGIN");
}

export function createRequestHandler(directory, logger = console.log, {lanPreview = false, releaseOnly = false} = {}) {
    const rootDirectory = resolvePhysicalPath(directory);
    const handleToolApi = releaseOnly ? null : createToolHandler({lanPreview});
    return async (request, response) => {
        setCommonHeaders(response);
        try {
            const requestUrl = new URL(request.url, "http://localhost");
            if (logger !== NOOP_LOGGER) {
                logger(`[${new Date().toLocaleString()}] ${request.method} ${requestUrl.pathname}`);
            }

            const localHost = !lanPreview && isLocalHost(request);
            if (requestUrl.pathname.startsWith("/api/tools/")) {
                if (!handleToolApi) {
                    return sendText(response, 404, "404 - File not found");
                }
                await handleToolApi(request, response, requestUrl.pathname, localHost);
            } else if (!lanPreview && !localHost) {
                sendText(response, 403, "403 - Forbidden");
            } else {
                await serveStatic(request, response, rootDirectory, requestUrl, lanPreview, releaseOnly);
            }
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
                    logger(`Request failed (${error.code || "INTERNAL_ERROR"}).`);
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

function validatePort(port) {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error("Port must be an integer from 0 to 65535.");
    }
}

export async function createServer(targetDirectory, startPort, bindAll, logger = console.log, {releaseOnly = false} = {}) {
    validatePort(startPort);
    const rootDirectory = await realpath(targetDirectory);
    if (!(await stat(rootDirectory)).isDirectory()) {
        throw new Error(`Not a directory: ${targetDirectory}`);
    }
    const host = bindAll ? "0.0.0.0" : "127.0.0.1";
    const lastPort = startPort === 0 ? 0 : Math.min(65535, startPort + SERVER_CONFIG.MAX_PORT_RETRIES - 1);
    const handler = createRequestHandler(rootDirectory, logger, {lanPreview: bindAll, releaseOnly});
    for (let port = startPort; port <= lastPort; port += 1) {
        const server = http.createServer({
            headersTimeout: SERVER_CONFIG.HEADERS_TIMEOUT_MS,
            requestTimeout: SERVER_CONFIG.REQUEST_TIMEOUT_MS
        }, handler);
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
    throw new Error(`No available port between ${startPort} and ${lastPort}.`);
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
    child.once("error", () => console.warn(`Could not start a browser. Open ${url}`));
    child.unref();
}

function printHelp() {
    console.log(`Whalgebra static server and local tools API

Usage:
  node tools/server/run_server.js [options]

Options:
  --dir <PATH>   Serve files from PATH (default: project root)
  --port <PORT>  Start at PORT (default: ${SERVER_CONFIG.DEFAULT_PORT}, 0 for an assigned port)
  --release      Serve only the release page, web app and downloads
  --lan          Listen on 0.0.0.0 and disable the tools API
  --local        Listen on 127.0.0.1 only (default)
  --open         Open the browser on startup
  --no-open      Do not launch a browser (default)
  --log          Log HTTP requests
  --no-log       Disable request logging (default)
  -h, --help     Show help`);
}

export function parseArguments(argv) {
    const options = {
        directory: SERVER_CONFIG.DEFAULT_DIR,
        port: SERVER_CONFIG.DEFAULT_PORT,
        lan: false,
        releaseOnly: false,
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
        } else if (argument === "--release") {
            options.releaseOnly = true;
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
                throw new Error(`Missing argument for ${argument}.`);
            }
            index += 1;
            if (argument === "--dir") {
                options.directory = path.resolve(value);
            } else {
                options.port = /^\d+$/u.test(value) ? Number(value) : NaN;
            }
        } else {
            throw new Error(`Unknown argument: ${argument}`);
        }
    }
    validatePort(options.port);
    return options;
}

async function runCli() {
    const options = parseArguments(process.argv.slice(2));
    if (options.help) {
        printHelp();
        return;
    }
    const logger = options.log ? console.log : NOOP_LOGGER;
    const {server, port} = await createServer(options.directory, options.port, options.lan, logger, {
        releaseOnly: options.releaseOnly
    });
    const localhostUrl = `http://localhost:${port}`;
    console.log("=".repeat(60));
    console.log("Server started.");
    if (options.releaseOnly) {
        console.log("Release mode only. Development tools are disabled.");
    }
    console.log(`Root: ${options.directory}`);
    console.log("-".repeat(60));
    console.log(`Local: ${localhostUrl}`);
    if (options.lan) {
        console.log(`LAN: http://${getLocalIp()}:${port}`);
    } else {
        console.log("LAN: Disabled (use --lan to enable)");
    }
    console.log("-".repeat(60));
    console.log("Refresh to see changes. Press Ctrl+C to stop.");
    console.log("=".repeat(60));

    if (options.open) {
        setTimeout(() => openBrowser(localhostUrl), 500);
    }
    process.once("SIGINT", () => {
        console.log("\nStopping server...");
        server.close(() => {
            console.log("Server stopped.");
            process.exitCode = 0;
        });
    });
}

if (isEntryPoint(import.meta)) {
    runCli().catch((error) => {
        console.error(`Error: ${error.message}`);
        process.exitCode = 1;
    });
}
