import {lstatSync, realpathSync, renameSync} from "node:fs";
import {mkdir, mkdtemp, rm} from "node:fs/promises";
import {EOL} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

export function nativeNewlines(content) {
    return content.replace(/\r\n?|\n/gu, EOL);
}

export function isSameOrAncestor(candidate, target) {
    const relative = path.relative(candidate, target);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolvePhysicalPath(value) {
    const absolute = path.resolve(value);
    // 与 fs/promises.realpath 使用相同的原生解析，统一 Windows 短路径和链接目标。
    // 仅拼接尚不存在的路径段。悬空链接本身存在，原生解析会报告无法解析。
    if (lstatSync(absolute, {throwIfNoEntry: false})) {
        return realpathSync.native(absolute);
    }
    const parent = path.dirname(absolute);
    if (parent === absolute) {
        return realpathSync.native(absolute);
    }
    return path.join(resolvePhysicalPath(parent), path.basename(absolute));
}

export function resolveProjectPath(value, fallback) {
    const fallbackPath = path.relative(PROJECT_ROOT, fallback);
    const resolvedPath = path.resolve(PROJECT_ROOT, value || fallbackPath);
    if (!isSameOrAncestor(PROJECT_ROOT, resolvedPath)) {
        const error = new Error("工具路径必须位于项目目录内。");
        error.code = "PATH_OUTSIDE_PROJECT";
        throw error;
    }
    return resolvedPath;
}

export function assertSafeOutputPaths(outputPaths, {
    inputPath,
    disallowOverlapping = false,
    message = "输出目录不能是磁盘/项目根目录，也不能包含输入文件。"
} = {}) {
    const resolvedOutputs = outputPaths.map((outputPath) => path.resolve(outputPath));
    for (const resolve of [path.resolve, resolvePhysicalPath]) {
        const outputs = resolvedOutputs.map((value) => resolve(value));
        const protectedPaths = [resolve(PROJECT_ROOT)];
        if (inputPath) {
            protectedPaths.push(resolve(inputPath));
        }
        const unsafe = outputs.some((output) => output === path.parse(output).root
            || protectedPaths.some((target) => isSameOrAncestor(output, target)));
        const overlap = disallowOverlapping && outputs.some((output, index) =>
            outputs.slice(index + 1).some((other) => isSameOrAncestor(output, other) || isSameOrAncestor(other, output)));
        if (unsafe || overlap) {
            const error = new Error(message);
            error.code = "UNSAFE_OUTPUT";
            throw error;
        }
    }

    return resolvedOutputs;
}

function checkOutputDirectory(target, force) {
    const entry = lstatSync(target, {throwIfNoEntry: false});
    if (entry && !entry.isDirectory()) {
        const error = new Error(`输出路径不是普通目录: ${target}`);
        error.code = "INVALID_OUTPUT_DIRECTORY";
        throw error;
    }
    if (entry && !force) {
        const error = new Error(`目标文件夹已存在: ${target}`);
        error.code = "OUTPUT_EXISTS";
        throw error;
    }
    return Boolean(entry);
}

export async function withStagedDirectories(targets, {force, logger}, build) {
    const stages = [];
    try {
        for (const target of targets) {
            checkOutputDirectory(target, force);
            const parent = path.dirname(target);
            await mkdir(parent, {recursive: true});
            const workspace = await mkdtemp(path.join(parent, ".whalgebra-build-"));
            const stage = {
                target, workspace,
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

        // 同步替换，避免同一进程的两个构建请求在备份和发布之间交错。
        try {
            for (const stage of stages) {
                if (checkOutputDirectory(stage.target, force)) {
                    renameSync(stage.target, stage.backup);
                    stage.backedUp = true;
                }
                renameSync(stage.output, stage.target);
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
                throw new AggregateError(errors, `发布失败且无法完整恢复。请检查备份目录: ${paths.join("、")}`);
            }
            throw publishError;
        }
        return result;
    } finally {
        for (const stage of stages) {
            if (!stage.keepWorkspace) {
                await rm(stage.workspace, {recursive: true, force: true}).catch((error) => {
                    logger(`无法清理构建临时目录 ${stage.workspace}: ${error.message}`);
                });
            }
        }
    }
}
