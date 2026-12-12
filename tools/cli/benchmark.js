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
    console.log(process.version, "启动耗时中位数 (ms)", median(0).toFixed(2), "启动堆内存中位数 (B)", median(1));
}

async function measureFontTransfers() {
    const {server, port} = await createServer(PROJECT_ROOT, 0, false, () => {
    });
    try {
        for (const font of ["LXGWWenKaiMono-Regular.ttf", "LXGWWenKaiMono-Medium.ttf"]) {
            const url = `http://127.0.0.1:${port}/assets/ui/fonts/${font}`;
            const first = await fetch(url);
            if (first.status !== 200) {
                throw new Error(font + " 加载失败");
            }
            const size = (await first.arrayBuffer()).byteLength;
            const etag = first.headers.get("etag");
            const second = await fetch(url, {headers: etag ? {"If-None-Match": etag} : {}});
            if (![200, 304].includes(second.status)) {
                throw new Error(font + " 复查失败");
            }
            console.log(font, "初始字节数", size, "再次请求", second.status, "正文字节数", (await second.arrayBuffer()).byteLength);
        }
    } finally {
        server.close();
    }
}

if (isEntryPoint(import.meta)) {
    measureStartup();
    await measureFontTransfers();
}
