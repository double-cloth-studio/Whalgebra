import {open, readdir, realpath} from "node:fs/promises";
import path from "node:path";

// 安装包发现与局域网下载共用同一条文件名规则。
export function matchInstaller(relative) {
    const match = /^dist\/whalgebra(?:-(v\d+\.\d+\.\d+))?(-win-x64\.exe|\.apk)$/u.exec(relative);
    if (!match) {
        return null;
    }
    return {platform: match[2] === ".apk" ? "android" : "windows", version: match[1] ?? null};
}

// 只读取根目录下的原始文件。缺少某项或无权读取时，其他平台仍可独立展示。
async function readLocal(target, read) {
    try {
        const physical = await realpath(target);
        if (path.relative(target, physical) !== "") {
            return null;
        }
        return await read(physical);
    } catch (error) {
        if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(error.code)) {
            return null;
        }
        throw error;
    }
}

async function readHeader(target) {
    return readLocal(target, async (physical) => {
        const file = await open(physical, "r");
        try {
            if (!(await file.stat()).isFile()) {
                return null;
            }
            const {buffer, bytesRead} = await file.read(Buffer.alloc(4096), 0, 4096, 0);
            return buffer.toString("utf8", 0, bytesRead);
        } finally {
            await file.close();
        }
    });
}

async function htmlVersion(target) {
    const header = await readHeader(target);
    return header?.match(/<!--\s*Whalgebra Version:\s*(v\d+\.\d+\.\d+)(?=\s|\||-->)/u)?.[1] ?? null;
}

export async function readReleases(root, {releaseOnly = false} = {}) {
    // 先展开根目录的 Windows 短路径等别名，根目录内的重定向仍由 readLocal 拒绝。
    const physicalRoot = await realpath(root);
    const dist = path.join(physicalRoot, "dist");
    const [standalone, web, files] = await Promise.all([
        releaseOnly ? null : htmlVersion(path.join(dist, "Whalgebra.html")),
        htmlVersion(path.join(physicalRoot, "src/index.html")),
        readLocal(dist, (directory) => readdir(directory, {withFileTypes: true}))
    ]);
    const installers = {};
    for (const file of files ?? []) {
        const match = file.isFile() && matchInstaller("dist/" + file.name);
        if (!match) {
            continue;
        }
        const {platform, version} = match;
        const current = installers[platform];
        if (current && (version ?? "").localeCompare(current.version ?? "", "en", {numeric: true}) <= 0) {
            continue;
        }
        const header = await readHeader(path.join(dist, file.name));
        if (header && !header.startsWith("version https://git-lfs.github.com/spec/")) {
            installers[platform] = {name: file.name, version};
        }
    }
    return {development: !releaseOnly, standalone, web, installers};
}
