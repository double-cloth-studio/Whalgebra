import {mkdir, readdir, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {fileURLToPath} from "node:url";
import {optimize} from "../../assets/lib/svgo.browser.js";
import {assertSafeOutputPaths, nativeNewlines, PROJECT_ROOT, withStagedDirectories} from "../shared/filesystem.js";

export {PROJECT_ROOT};

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export const CONFIG = Object.freeze({
    inputDir: path.join(PROJECT_ROOT, "tmp", "input"),
    outputDir: path.join(PROJECT_ROOT, "tmp", "output-css"),
    tempDir: path.join(PROJECT_ROOT, "tmp", "output-svg"),
    outputCssName: "icons.css",
    defaultHeight: "5dvmin"
});

const ANSI = Object.freeze({
    cyan: "\u001b[96m",
    green: "\u001b[92m",
    yellow: "\u001b[93m",
    red: "\u001b[91m",
    grey: "\u001b[90m",
    bold: "\u001b[1m",
    reset: "\u001b[0m"
});

function colorize(text, color, enabled) {
    return enabled ? `${color}${text}${ANSI.reset}` : text;
}

function formatBytes(size) {
    const labels = ["B", "KB", "MB", "GB", "TB"];
    let value = size;
    let index = 0;
    while (Math.abs(value) >= 1024 && index < labels.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${value.toFixed(1)}${labels[index]}`;
}

function uniqueCssClassname(filename, usedClasses) {
    let cleanName = path.parse(filename).name.replace(/[^a-zA-Z0-9_-]/gu, "_");
    if (/^\d/u.test(cleanName)) {
        cleanName = `_${cleanName}`;
    }
    let name = cleanName;
    let suffix = 2;
    while (usedClasses.has(name)) {
        name = `${cleanName}_${suffix}`;
        suffix += 1;
    }
    usedClasses.add(name);
    return `._${name}_`;
}

function formatPath(targetPath) {
    return path.relative(process.cwd(), targetPath).replaceAll(path.sep, "/") || ".";
}

export function optimizeSvg(source) {
    return optimize(source, {
        multipass: true,
        js2svg: {pretty: false},
        plugins: [
            {
                name: "requireSvgRoot",
                fn(root) {
                    const elements = root.children.filter((child) => child.type === "element");
                    const element = elements[0];
                    const prefix = element?.name.match(/^([^:]+):svg$/u)?.[1];
                    const svgRoot = element?.name === "svg"
                        ? (element.attributes.xmlns ?? SVG_NAMESPACE) === SVG_NAMESPACE
                        : prefix && element.attributes[`xmlns:${prefix}`] === SVG_NAMESPACE;
                    if (elements.length !== 1 || !svgRoot) {
                        throw new Error("输入文件需要一个 SVG 根元素。");
                    }
                }
            },
            "preset-default",
            {name: "removeAttrs", params: {attrs: "data-name"}},
            "removeDimensions"
        ]
    }).data;
}

export async function compressSvg({
    inputDir = CONFIG.inputDir,
    outputDir = CONFIG.outputDir,
    tempDir = CONFIG.tempDir,
    outputCssName = CONFIG.outputCssName,
    defaultHeight = CONFIG.defaultHeight,
    logger = console.log,
    colors = process.stdout.isTTY
} = {}) {
    const inputPath = path.resolve(inputDir);
    const [outputPath, tempPath] = assertSafeOutputPaths([outputDir, tempDir], {
        inputPath,
        disallowOverlapping: true,
        message: "输出目录不能包含输入目录、项目根目录或彼此嵌套。"
    });

    if (typeof outputCssName !== "string" || !outputCssName.trim() || outputCssName === "." || outputCssName === ".."
        || path.win32.basename(outputCssName) !== outputCssName || outputCssName.includes(":")) {
        throw new Error("CSS 输出名称必须是单个文件名。");
    }

    const entries = await readdir(inputPath, {withFileTypes: true}).catch(async (cause) => {
        if (cause.code !== "ENOENT") {
            throw cause;
        }
        await mkdir(inputPath, {recursive: true});
        const error = new Error(`未找到输入目录，已自动创建: ${formatPath(inputPath)}`);
        error.code = "INPUT_CREATED";
        throw error;
    });
    const inputFiles = entries
        .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === ".svg")
        .map((entry) => entry.name)
        .sort();

    if (inputFiles.length === 0) {
        logger(`[WARN] 输入目录没有 SVG 文件: ${formatPath(inputPath)}`);
        return {inputPath, outputPath, tempPath, totalFiles: 0, successCount: 0};
    }

    logger("");
    logger(colorize("== SVG OPTIMIZER ENGINE ==", ANSI.cyan, colors));
    logger(`Input Dir       : ${formatPath(inputPath)}`);
    logger(`Target Files    : ${inputFiles.length} SVG(s)`);
    logger("-".repeat(60));

    const startTime = performance.now();
    const outputFile = path.join(outputPath, outputCssName);
    let totalOriginalSize = 0;
    let totalOptimizedSize = 0;
    const successCount = await withStagedDirectories([outputPath, tempPath], {force: true, logger}, async ([cssDir, svgDir]) => {
        const cssRules = [];
        const usedClasses = new Set();
        for (const [index, filename] of inputFiles.entries()) {
            let source;
            let optimizedSvg;
            try {
                source = await readFile(path.join(inputPath, filename), "utf8");
                optimizedSvg = optimizeSvg(source);
                if (!optimizedSvg) {
                    throw new Error("优化结果为空");
                }
            } catch (error) {
                logger(colorize(`${String(index + 1).padEnd(4)} FAIL     ${filename.slice(0, 24).padEnd(25)} ${error.message}`, ANSI.red, colors));
                continue;
            }

            await writeFile(path.join(svgDir, filename), nativeNewlines(optimizedSvg), "utf8");
            const base64 = Buffer.from(optimizedSvg, "utf8").toString("base64");
            cssRules.push(`${uniqueCssClassname(filename, usedClasses)} {\n    height: ${defaultHeight};\n    content: url(data:image/svg+xml;base64,${base64});\n}`);
            const originalSize = Buffer.byteLength(source, "utf8");
            const optimizedSize = Buffer.byteLength(optimizedSvg, "utf8");
            totalOriginalSize += originalSize;
            totalOptimizedSize += optimizedSize;
            const savingsPercent = originalSize > 0 ? ((originalSize - optimizedSize) / originalSize) * 100 : 0;
            logger(`${String(index + 1).padEnd(4)} DONE     ${filename.slice(0, 24).padEnd(25)} ${formatBytes(originalSize)} -> ${formatBytes(optimizedSize)} (v${savingsPercent.toFixed(0)}%)`);

            if (/<(text|tspan|textPath|flowRoot)\b/iu.test(source)) {
                logger(colorize("     [WARN] Font detected (<text>). Please convert to outlines.", ANSI.yellow, colors));
            }
        }

        logger("-".repeat(60));
        if (cssRules.length === 0) {
            const error = new Error("没有可发布的有效 SVG。");
            error.code = "NO_VALID_SVG";
            throw error;
        }
        const header = "/* 由 svg_compressor 生成的 Base64 图标 */\n\n";
        await writeFile(path.join(cssDir, outputCssName), nativeNewlines(header + cssRules.join("\n\n")), "utf8");
        return cssRules.length;
    });
    const duration = (performance.now() - startTime) / 1000;
    const totalSaved = totalOriginalSize - totalOptimizedSize;
    const totalSavedPercent = totalOriginalSize > 0 ? (totalSaved / totalOriginalSize) * 100 : 0;
    logger("");
    logger(colorize("== BUILD SUCCESSFUL ==", ANSI.green, colors));
    logger(`Time            : ${duration.toFixed(2)}s`);
    logger(`Status          : ${successCount}/${inputFiles.length} files processed`);
    logger(`Total Size      : ${formatBytes(totalOriginalSize)} -> ${formatBytes(totalOptimizedSize)}`);
    logger(`Saved           : ${formatBytes(totalSaved)} (${totalSavedPercent.toFixed(1)}%)`);
    logger(`Output          : ${formatPath(outputFile)}`);
    logger(`Temp Dir        : ${formatPath(tempPath)}`);

    return {
        inputPath,
        outputPath,
        tempPath,
        outputFile,
        totalFiles: inputFiles.length,
        successCount,
        totalOriginalSize,
        totalOptimizedSize
    };
}

function printHelp() {
    console.log(`SVG 压缩与 CSS 生成工具

用法:
  node tools/cli/svg_compressor.js [选项]

选项:
  -i, --input <PATH>  指定输入文件夹路径
  --output <PATH>     指定 CSS 输出文件夹
  --temp <PATH>       指定优化后 SVG 输出文件夹
  -h, --help          显示帮助`);
}

function parseArguments(argv) {
    const result = {inputDir: CONFIG.inputDir, outputDir: CONFIG.outputDir, tempDir: CONFIG.tempDir};
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === "-h" || argument === "--help") {
            result.help = true;
        } else if (["-i", "--input", "--output", "--temp"].includes(argument)) {
            const value = argv[index + 1];
            if (!value || value.startsWith("-")) {
                throw new Error(`${argument} 缺少路径参数。`);
            }
            index += 1;
            if (argument === "-i" || argument === "--input") {
                result.inputDir = path.resolve(value);
            }
            if (argument === "--output") {
                result.outputDir = path.resolve(value);
            }
            if (argument === "--temp") {
                result.tempDir = path.resolve(value);
            }
        } else {
            throw new Error(`未知参数: ${argument}`);
        }
    }
    return result;
}

async function runCli() {
    const options = parseArguments(process.argv.slice(2));
    if (options.help) {
        printHelp();
        return;
    }
    await compressSvg(options);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli().catch((error) => {
        console.error(`[ERROR] ${error.message}`);
        if (error.code === "INPUT_CREATED") {
            console.error("[INFO] 操作指南: 请将 SVG 文件放入输入文件夹后重新运行本工具。");
        }
        process.exitCode = 1;
    });
}
