import {isUtf8} from "node:buffer";
import {lstatSync, realpathSync, renameSync} from "node:fs";
import {mkdir, mkdtemp, readFile, rm} from "node:fs/promises";
import {EOL} from "node:os";
import path from "node:path";
import process from "node:process";
import {fileURLToPath} from "node:url";

export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

export function isEntryPoint(meta) {
    // Node 20 没有 import.meta.main，按平台路径规则比较命令入口。
    return meta.main ?? Boolean(process.argv[1] && path.relative(process.argv[1], fileURLToPath(meta.url)) === "");
}

export function nativeNewlines(content) {
    return content.replace(/\r\n?|\n/gu, EOL);
}

export async function readUtf8File(file) {
    // 拒绝解码时会产生替换字符的字节序列，保留原文件的 BOM 和换行。
    const bytes = await readFile(file);
    if (!isUtf8(bytes)) {
        throw Object.assign(new Error(`Invalid UTF-8 input: ${file}`), {code: "INVALID_INPUT_FILE"});
    }
    return bytes.toString("utf8");
}

export function isPortableFilename(name) {
    return typeof name === "string" && name.trim().length > 0 && Buffer.byteLength(name) <= 255
        && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/u.test(name)
        && !/^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/iu.test(name);
}

export function isSameOrAncestor(candidate, target) {
    const relative = path.relative(candidate, target);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolvePhysicalPath(value) {
    let current = path.resolve(value);
    const missing = [];
    // 与 fs/promises.realpath 使用相同的原生解析，统一 Windows 短路径和链接目标。
    // 仅拼接尚不存在的路径段。悬空链接本身存在，原生解析会报告无法解析。
    while (!lstatSync(current, {throwIfNoEntry: false})) {
        const parent = path.dirname(current);
        if (parent === current) {
            break;
        }
        missing.push(path.basename(current));
        current = parent;
    }
    return path.join(realpathSync.native(current), ...missing.reverse());
}

export function resolveProjectPath(value, fallback) {
    const fallbackPath = path.relative(PROJECT_ROOT, fallback);
    const resolvedPath = path.resolve(PROJECT_ROOT, value || fallbackPath);
    if (!isSameOrAncestor(PROJECT_ROOT, resolvedPath)) {
        const error = new Error("Tool paths must stay inside the project.");
        error.code = "PATH_OUTSIDE_PROJECT";
        throw error;
    }
    return resolvedPath;
}

function overlaps(first, second) {
    return isSameOrAncestor(first, second) || isSameOrAncestor(second, first);
}

export function assertSafeOutputPaths(outputPaths, {
    inputPath,
    readOnlyDirectories = [],
    disallowOverlapping = false,
    message = "Output must not replace protected paths or overlap read-only inputs."
} = {}) {
    if (outputPaths.some((value) => typeof value !== "string" || !value.trim())) {
        throw Object.assign(new Error("Output directories must be non-empty paths."), {code: "INVALID_ARGUMENT"});
    }
    const resolvedOutputs = outputPaths.map((outputPath) => path.resolve(outputPath));
    for (const resolve of [path.resolve, resolvePhysicalPath]) {
        const outputs = resolvedOutputs.map((value) => resolve(value));
        const protectedPaths = [resolve(PROJECT_ROOT), resolve(process.cwd()), resolve(path.join(PROJECT_ROOT, "tmp"))];
        if (inputPath) {
            protectedPaths.push(resolve(inputPath));
        }
        const sources = readOnlyDirectories.map((value) => resolve(value));
        const unsafe = outputs.some((output) => output === path.parse(output).root
            || sources.some((source) => overlaps(output, source))
            || protectedPaths.some((target) => isSameOrAncestor(output, target)));
        const overlap = disallowOverlapping && outputs.some((output, index) =>
            outputs.slice(index + 1).some((other) => overlaps(output, other)));
        if (unsafe || overlap) {
            const error = new Error(message);
            error.code = "UNSAFE_OUTPUT";
            throw error;
        }
    }

    return resolvedOutputs;
}

function inspectDirectory(target) {
    const entry = lstatSync(target, {bigint: true, throwIfNoEntry: false});
    if (entry && !entry.isDirectory()) {
        const error = new Error(`Expected a regular output directory: ${target}`);
        error.code = "INVALID_OUTPUT_DIRECTORY";
        throw error;
    }
    return entry;
}

function publishDirectories(stages) {
    // 同步替换，避免同一进程在备份和发布之间看到空目录。
    try {
        for (const stage of stages) {
            const {requested, target, original} = stage;
            const current = inspectDirectory(requested);
            if (path.relative(target, resolvePhysicalPath(requested)) !== "") {
                throw Object.assign(new Error("The physical output path changed during the build."), {code: "UNSAFE_OUTPUT"});
            }
            // force 只授权覆盖构建开始时的目录。其他进程新建或换入的目录须保留。
            if (current?.dev !== original?.dev || current?.ino !== original?.ino || current?.mtimeNs !== original?.mtimeNs) {
                throw Object.assign(new Error("The output changed during the build. Inspect it before trying again."), {code: "OUTPUT_BUSY"});
            }
            if (current) {
                renameSync(target, stage.backup);
                stage.backedUp = true;
            }
            renameSync(stage.output, target);
            stage.published = true;
        }
    } catch (publishError) {
        const errors = [publishError];
        for (const stage of [...stages].reverse()) {
            try {
                if (stage.published) {
                    renameSync(stage.target, stage.output);
                }
                if (stage.backedUp) {
                    renameSync(stage.backup, stage.target);
                }
            } catch (error) {
                stage.keepWorkspace = true;
                errors.push(error);
            }
        }
        if (errors.length > 1) {
            const paths = stages.filter((stage) => stage.keepWorkspace).map((stage) => stage.workspace);
            throw new AggregateError(errors, `Publishing and recovery failed. Inspect the backups in ${paths.join(", ")}`);
        }
        throw publishError;
    }
}

// 从生成到清理都占用目标，避免另一次构建替换暂存目录的父目录或正在读取的输入。
const activeBuilds = new Set();

function conflictsWithInputs(outputs, build) {
    return outputs.some((output) => build.readOnlyDirectories.some((source) => overlaps(output, source))
        || build.inputs.some((input) => isSameOrAncestor(output, input)));
}

export async function withStagedDirectories(outputPaths, {
    force = false, logger = console.log, inputPath, readOnlyDirectories = []
}, build) {
    // 参数预检之后可能已经等待过文件读取，再次核对链接目标再创建暂存目录。
    const targets = assertSafeOutputPaths(outputPaths, {inputPath, readOnlyDirectories, disallowOverlapping: true});
    const destinations = targets.map((requested) => ({requested, target: resolvePhysicalPath(requested)}));
    const current = {
        outputs: [...targets, ...destinations.map(({target}) => target)],
        readOnlyDirectories: [...readOnlyDirectories, ...readOnlyDirectories.map(resolvePhysicalPath)],
        inputs: inputPath ? [inputPath, resolvePhysicalPath(inputPath)] : []
    };
    for (const active of activeBuilds) {
        if (active.outputs.some((output) => current.outputs.some((other) => overlaps(output, other)))
            || conflictsWithInputs(active.outputs, current) || conflictsWithInputs(current.outputs, active)) {
            throw Object.assign(new Error("Another build is using this directory."), {code: "OUTPUT_BUSY"});
        }
    }
    // 忙碌优先于覆盖确认，避免将其他任务正在替换的目录作为可覆盖目标。
    for (const destination of destinations) {
        destination.original = inspectDirectory(destination.requested);
        if (destination.original && force !== true) {
            const error = new Error(`Output directory already exists: ${destination.requested}`);
            error.code = "OUTPUT_EXISTS";
            throw error;
        }
    }
    activeBuilds.add(current);
    const stages = [];
    try {
        for (const destination of destinations) {
            const parent = path.dirname(destination.target);
            await mkdir(parent, {recursive: true});
            const workspace = await mkdtemp(path.join(parent, ".whalgebra-build-"));
            const stage = {
                ...destination, workspace,
                output: path.join(workspace, "output"),
                backup: path.join(workspace, "previous"),
                backedUp: false,
                published: false,
                keepWorkspace: false
            };
            stages.push(stage);
            await mkdir(stage.output);
        }
        const result = await build(stages.map((stage) => stage.output));

        publishDirectories(stages);
        return result;
    } finally {
        try {
            for (const stage of stages) {
                if (stage.keepWorkspace) {
                    continue;
                }
                await rm(stage.workspace, {recursive: true, force: true}).catch((error) => {
                    logger(`[WARN] Could not remove build directory ${stage.workspace}: ${error.message}`);
                });
            }
        } finally {
            activeBuilds.delete(current);
        }
    }
}
