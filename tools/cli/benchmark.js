import {execFileSync} from "node:child_process";
import process from "node:process";
import {createServer} from "../server/run_server.js";
import {isEntryPoint, PROJECT_ROOT} from "../shared/filesystem.js";

// 每轮使用独立进程，计时只包括加载服务模块和开始监听，不计进程创建时间。
const probe = `
    const t = performance.now();
    const {createServer} = await import("./tools/server/run_server.js");
    const {server} = await createServer(".", 0, false, () => {});
    console.log(JSON.stringify([performance.now() - t, process.memoryUsage().heapUsed]));
    server.close();
`;

function measureStartup() {
    const runs = Array.from({length: 11}, () => {
        const output = execFileSync(process.execPath, ["--input-type=module", "-e", probe], {
            cwd: PROJECT_ROOT, encoding: "utf8", timeout: 15_000
        });
        return JSON.parse(output);
    });
    const median = (column) => runs.map((row) => row[column]).sort((a, b) => a - b)[Math.floor(runs.length / 2)];
    console.log(process.version, "Median startup (ms)", median(0).toFixed(2), "Median heap (B)", median(1));
}

async function bodySize(response) {
    let size = 0;
    if (response.body) {
        for await (const chunk of response.body) {
            size += chunk.byteLength;
        }
    }
    return size;
}

async function measureFontTransfers() {
    const {server, port} = await createServer(PROJECT_ROOT, 0, false, () => {
    });
    try {
        for (const font of ["LXGWWenKaiMono-Regular.ttf", "LXGWWenKaiMono-Medium.ttf"]) {
            const url = `http://127.0.0.1:${port}/assets/ui/fonts/${font}`;
            const first = await fetch(url);
            const size = await bodySize(first);
            const etag = first.headers.get("etag");
            if (first.status !== 200 || !size || !etag) {
                throw new Error(`Invalid initial font response for ${font} (HTTP ${first.status}).`);
            }
            const second = await fetch(url, {headers: {"If-None-Match": etag}});
            const repeated = await bodySize(second);
            console.log(font, "Initial", first.status, "bytes", size, "Repeat", second.status, "bytes", repeated);
            if (second.status !== 304 || repeated !== 0 || second.headers.get("etag") !== etag) {
                throw new Error(`Font revalidation failed for ${font}.`);
            }
        }
    } finally {
        server.close();
    }
}

if (isEntryPoint(import.meta)) {
    measureStartup();
    await measureFontTransfers();
}
