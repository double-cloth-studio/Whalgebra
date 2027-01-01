import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {mkdir, stat, writeFile} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import {assertSafeOutputPaths, isEntryPoint, isPortableFilename, nativeNewlines, PROJECT_ROOT, readUtf8File, withStagedDirectories} from "../shared/filesystem.js";
import {REVERSE_CONFIG as GLOBAL_CONFIG} from "../shared/tool_config.js";

export {GLOBAL_CONFIG, PROJECT_ROOT};

export function calculateHash(content) {
    return createHash("md5").update(content, GLOBAL_CONFIG.ENCODING).digest("hex").slice(0, 8);
}

export function dedent(content) {
    const normalized = content.replace(/\r\n?/gu, "\n");
    // 首个非空行顶格时不可能有公共缩进，避免为大段脚本分配整份行数组。
    const first = normalized.search(/\S/u);
    if (first <= 0 || normalized[first - 1] === "\n") {
        return normalized;
    }
    const lines = normalized.split("\n");
    let prefix;
    for (const line of lines) {
        if (!/\S/u.test(line)) {
            continue;
        }
        if (prefix === undefined) {
            prefix = line.match(/^[\t ]*/u)[0];
        } else {
            let index = 0;
            while (index < prefix.length && prefix[index] === line[index]) {
                index += 1;
            }
            prefix = prefix.slice(0, index);
        }
        if (!prefix) {
            return normalized;
        }
    }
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

async function writeAsset(directory, filename, content, nextSuffix) {
    const extension = path.extname(filename);
    const name = path.basename(filename, extension);
    // 按原文件名记住下一序号。已有的显式序号和大小写别名由文件系统最终裁决。
    for (let counter = nextSuffix.get(filename) ?? 0; ; counter += 1) {
        const suffixed = counter ? `${name}_${counter}${extension}` : filename;
        const candidate = Buffer.byteLength(suffixed) <= 255
                          ? suffixed : `extracted_${calculateHash(name)}_${counter}${extension}`;
        try {
            await writeFile(path.join(directory, candidate), content, {encoding: GLOBAL_CONFIG.ENCODING, flag: "wx"});
            nextSuffix.set(filename, counter + 1);
            return candidate;
        } catch (error) {
            if (error.code !== "EEXIST") {
                throw error;
            }
        }
    }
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
    const nextSuffix = new Map();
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
        const safeId = tagId && isPortableFilename(tagId + extension);
        const filename = safeId ? tagId + extension : `extracted_${calculateHash(content)}${extension}`;
        const savedName = await writeAsset(path.join(stagedPath, directory), filename, nativeNewlines(content), nextSuffix);
        result += html.slice(cursor, match.index);
        cursor = tag.lastIndex;
        const relativePath = `./${directory}/${encodeURIComponent(savedName)}`;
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
        logger(`  [${extension.slice(1).toUpperCase()}] Extracted ${directory}/${savedName}`);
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
    if (typeof force !== "boolean" || typeof noDedent !== "boolean") {
        throw Object.assign(new Error("force and noDedent must be booleans."), {code: "INVALID_ARGUMENT"});
    }
    if (typeof inputFile !== "string" || !inputFile.trim()) {
        throw Object.assign(new Error("Input file must be a non-empty path."), {code: "INVALID_ARGUMENT"});
    }
    const inputPath = path.resolve(inputFile);

    const inputStat = await stat(inputPath).catch((error) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") {
            return null;
        }
        throw error;
    });
    if (!inputStat) {
        const error = new Error(`Input file not found: ${inputPath}`);
        error.code = "INPUT_NOT_FOUND";
        throw error;
    }
    if (!inputStat.isFile()) {
        const error = new Error(`Expected a regular input file: ${inputPath}`);
        error.code = "INVALID_INPUT_FILE";
        throw error;
    }
    const [outputPath] = assertSafeOutputPaths([outputDir], {inputPath});
    logger(`Processing: ${path.basename(inputPath)}`);
    logger(`Output to: ${outputPath}`);
    logger("-".repeat(40));

    const outputHtmlPath = path.join(outputPath, "index.html");
    const {cssCount, jsCount} = await withStagedDirectories([outputPath], {force, logger, inputPath}, async ([stagedPath]) => {
        const source = await readUtf8File(inputPath);
        if (!/\S/u.test(source) || source.trimStart().startsWith("version https://git-lfs.github.com/spec/")) {
            throw Object.assign(new Error(`Expected a non-empty HTML file: ${inputPath}`), {code: "INVALID_INPUT_FILE"});
        }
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
    console.log(`Extract inline CSS and JavaScript from an HTML file and update its references.

Usage:
  node tools/cli/reverse_build.js [input_file] [options]

Options:
  -o, --out <PATH>  Select an output directory
  --no-dedent       Preserve indentation and surrounding whitespace
  -f, --force       Replace the output after a successful build without prompting
  -h, --help        Show help

Defaults:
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
            if (!argv[index]?.trim() || argv[index].startsWith("-")) {
                throw new Error(`Missing path for ${argument}.`);
            }
            result.outputDir = path.resolve(argv[index]);
        } else if (argument.startsWith("-")) {
            throw new Error(`Unknown argument: ${argument}`);
        } else if (!hasInput) {
            result.inputFile = path.resolve(argument);
            hasInput = true;
        } else {
            throw new Error(`Unexpected argument: ${argument}`);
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
        try {
            const answer = await prompt.question(`\n[Warning] Output directory already exists: ${options.outputDir}\nReplace the entire directory after a successful build? [y/N]: `);
            if (answer.trim().toLowerCase() !== "y") {
                console.log("Build cancelled.");
                return;
            }
            options.force = true;
        } finally {
            prompt.close();
        }
    }

    await reverseBuild(options);
}

if (isEntryPoint(import.meta)) {
    runCli().catch((error) => {
        console.error(`Error: ${error.message}`);
        process.exitCode = 1;
    });
}
