import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {mkdir, readFile, stat, writeFile} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import {fileURLToPath} from "node:url";
import {assertSafeOutputPaths, nativeNewlines, PROJECT_ROOT, withStagedDirectories} from "../shared/filesystem.js";

export {PROJECT_ROOT};

export const GLOBAL_CONFIG = Object.freeze({
    DEFAULT_INPUT_FILE: path.join(PROJECT_ROOT, "dist", "Whalgebra.html"),
    DEFAULT_OUTPUT_DIR: path.join(PROJECT_ROOT, "src"),
    ENCODING: "utf8",
    CSS_DIR_NAME: "css",
    JS_DIR_NAME: "js"
});

export function calculateHash(content) {
    return createHash("md5").update(content, GLOBAL_CONFIG.ENCODING).digest("hex").slice(0, 8);
}

function commonWhitespacePrefix(values) {
    if (values.length === 0) {
        return "";
    }

    let prefix = values[0];
    for (const value of values.slice(1)) {
        let index = 0;
        while (index < prefix.length && index < value.length && prefix[index] === value[index]) {
            index += 1;
        }
        prefix = prefix.slice(0, index);
        if (!prefix) {
            break;
        }
    }
    return prefix;
}

export function dedent(content) {
    const lines = content.replace(/\r\n?/g, "\n").split("\n");
    const indents = lines
        .filter((line) => /\S/.test(line))
        .map((line) => line.match(/^[\t ]*/u)[0]);
    const prefix = commonWhitespacePrefix(indents);
    return lines.map((line) => line.startsWith(prefix) ? line.slice(prefix.length) : line).join("\n");
}

function parseAttributes(source) {
    const attributes = new Map();
    const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
    for (const [raw, name, doubleQuoted, singleQuoted, unquoted] of source.matchAll(pattern)) {
        const key = name.toLowerCase();
        if (!attributes.has(key)) {
            attributes.set(key, {raw, value: doubleQuoted ?? singleQuoted ?? unquoted ?? ""});
        }
    }
    return attributes;
}

function uniqueFilepath(directory, filename) {
    const extension = path.extname(filename);
    const name = path.basename(filename, extension);
    let candidate = path.join(directory, filename);
    let counter = 1;

    while (existsSync(candidate)) {
        const suffixed = `${name}_${counter}${extension}`;
        candidate = path.join(directory, Buffer.byteLength(suffixed) <= 255
            ? suffixed : `extracted_${calculateHash(name)}_${counter}${extension}`);
        counter += 1;
    }
    return candidate;
}

const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "iframe", "noembed", "noframes", "noscript", "xmp"]);
const SCRIPT_TYPES = new Set(["", "text/javascript", "application/javascript", "module"]);

async function extractInlineAssets(html, stagedPath, noDedent, logger) {
    // 跳过完整注释和带引号的属性。原文元素内部的类标签文本不可作为新的开始标签。
    const tag = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w.:-]*)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>/giu;
    let result = "";
    let cursor = 0;
    let templateDepth = 0;
    const counts = {cssCount: 0, jsCount: 0};
    let match;
    while ((match = tag.exec(html))) {
        const [, closing, name, attributeText] = match;
        const tagName = name?.toLowerCase();
        if (tagName === "template") {
            templateDepth = closing ? Math.max(0, templateDepth - 1) : templateDepth + 1;
            continue;
        }
        if (closing || !RAW_TEXT_TAGS.has(tagName)) {
            continue;
        }
        const startContent = tag.lastIndex;
        const closingTag = new RegExp(`<\\/${tagName}\\s*>`, "giu");
        closingTag.lastIndex = startContent;
        const end = closingTag.exec(html);
        if (!end) {
            break;
        }
        tag.lastIndex = closingTag.lastIndex;
        if (templateDepth || (tagName !== "script" && tagName !== "style")) {
            continue;
        }

        const attributes = parseAttributes(attributeText);
        const type = (attributes.get("type")?.value ?? "").trim().toLowerCase();
        const isStyle = tagName === "style";
        if (isStyle && type && type !== "text/css") {
            continue;
        }
        if (!isStyle && (attributes.has("src") || !SCRIPT_TYPES.has(type))) {
            continue;
        }
        const rawContent = html.slice(startContent, end.index);
        if (!rawContent.trim()) {
            continue;
        }
        const content = noDedent ? rawContent : dedent(rawContent).trim();
        const directory = isStyle ? GLOBAL_CONFIG.CSS_DIR_NAME : GLOBAL_CONFIG.JS_DIR_NAME;
        const extension = isStyle ? ".css" : ".js";
        const tagId = attributes.get("id")?.value;
        const safeId = tagId && !/[<>:"/\\|?*\x00-\x1f]/u.test(tagId)
            && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(tagId)
            && Buffer.byteLength(tagId + extension) <= 255;
        const filename = safeId ? tagId + extension : `extracted_${calculateHash(content)}${extension}`;
        const filePath = uniqueFilepath(path.join(stagedPath, directory), filename);
        await writeFile(filePath, nativeNewlines(content), GLOBAL_CONFIG.ENCODING);
        result += html.slice(cursor, match.index);
        cursor = tag.lastIndex;
        const relativePath = `./${directory}/${encodeURIComponent(path.basename(filePath))}`;
        if (isStyle) {
            const media = attributes.get("media");
            result += `<link rel="stylesheet" href="${relativePath}"${media ? " " + media.raw : ""}>`;
            counts.cssCount += 1;
        } else {
            const cleanAttributes = attributeText.trimEnd();
            const separator = cleanAttributes ? " " : "";
            result += `<script${cleanAttributes}${separator} src="${relativePath}"></script>`;
            counts.jsCount += 1;
        }
        logger(`  [${extension.slice(1).toUpperCase()}] 已提取 ${directory}/${path.basename(filePath)}`);
    }
    return {html: result + html.slice(cursor), ...counts};
}

export async function reverseBuild({
    inputFile = GLOBAL_CONFIG.DEFAULT_INPUT_FILE,
    outputDir = GLOBAL_CONFIG.DEFAULT_OUTPUT_DIR,
    noDedent = false,
    force = false,
    logger = console.log
} = {}) {
    const inputPath = path.resolve(inputFile);
    const outputPathValue = outputDir || path.join(process.cwd(), `split_files_of_${path.parse(inputPath).name}`);

    const inputStat = await stat(inputPath).catch((error) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") {
            return null;
        }
        throw error;
    });
    if (!inputStat) {
        const error = new Error(`找不到输入文件: ${inputPath}`);
        error.code = "INPUT_NOT_FOUND";
        throw error;
    }
    if (!inputStat.isFile()) {
        const error = new Error(`输入路径不是普通文件: ${inputPath}`);
        error.code = "INVALID_INPUT_FILE";
        throw error;
    }
    const [outputPath] = assertSafeOutputPaths([outputPathValue], {
        inputPath,
        message: "输出目录不能是磁盘/项目根目录，也不能包含输入文件。"
    });
    logger(`Processing: ${path.basename(inputPath)}`);
    logger(`Output to: ${outputPath}`);
    logger("-".repeat(40));

    const outputHtmlPath = path.join(outputPath, "index.html");
    const {cssCount, jsCount} = await withStagedDirectories([outputPath], {force, logger}, async ([stagedPath]) => {
        const source = await readFile(inputPath, GLOBAL_CONFIG.ENCODING);
        await mkdir(path.join(stagedPath, GLOBAL_CONFIG.CSS_DIR_NAME));
        await mkdir(path.join(stagedPath, GLOBAL_CONFIG.JS_DIR_NAME));
        const result = await extractInlineAssets(source, stagedPath, noDedent, logger);
        await writeFile(path.join(stagedPath, ".nojekyll"), "", GLOBAL_CONFIG.ENCODING);
        await writeFile(path.join(stagedPath, "index.html"), result.html, GLOBAL_CONFIG.ENCODING);
        return {cssCount: result.cssCount, jsCount: result.jsCount};
    });

    logger("-".repeat(40));
    logger("Success! Process completed.");
    logger(`  - Input:  ${inputPath}`);
    logger(`  - Output: ${outputHtmlPath}`);
    logger(`  - Stats:  ${cssCount} CSS files, ${jsCount} JS files extracted.`);

    return {
        inputPath,
        outputPath,
        outputHtmlPath,
        cssCount,
        jsCount
    };
}

function printHelp() {
    console.log(`将 HTML 文件中的内联 CSS (<style>) 和 JS (<script>) 提取为独立文件。
自动更新 HTML 中的引用链接，并生成输出文件夹。

用法:
  node tools/cli/reverse_build.js [input_file] [选项]

选项:
  -o, --out <PATH>  指定输出文件夹
  --no-dedent       禁用智能去缩进
  -f, --force       构建成功后替换目标文件夹，跳过确认提示
  -h, --help        显示帮助

默认配置:
  Input File: dist/Whalgebra.html
  Output Dir: src`);
}

function parseArguments(argv) {
    const result = {inputFile: GLOBAL_CONFIG.DEFAULT_INPUT_FILE, outputDir: GLOBAL_CONFIG.DEFAULT_OUTPUT_DIR, noDedent: false, force: false};
    let hasInput = false;

    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === "-h" || argument === "--help") {
            result.help = true;
        } else if (argument === "-f" || argument === "--force") {
            result.force = true;
        } else if (argument === "--no-dedent") {
            result.noDedent = true;
        } else if (argument === "-o" || argument === "--out") {
            index += 1;
            if (!argv[index] || argv[index].startsWith("-")) {
                throw new Error(`${argument} 缺少路径参数。`);
            }
            result.outputDir = path.resolve(argv[index]);
        } else if (argument.startsWith("-")) {
            throw new Error(`未知参数: ${argument}`);
        } else if (!hasInput) {
            result.inputFile = path.resolve(argument);
            hasInput = true;
        } else {
            throw new Error(`多余参数: ${argument}`);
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

    if (existsSync(options.outputDir) && !options.force) {
        const prompt = readline.createInterface({input: process.stdin, output: process.stdout});
        const answer = (await prompt.question(`\n[Warning] 目标文件夹已存在: ${options.outputDir}\n是否在构建成功后替换该目录? [y/N]: `)).trim().toLowerCase();
        prompt.close();
        if (answer !== "y") {
            console.log("操作已取消。");
            return;
        }
        options.force = true;
    }

    await reverseBuild(options);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli().catch((error) => {
        console.error(`Error: ${error.message}`);
        process.exitCode = 1;
    });
}
