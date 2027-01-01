import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdirSync, writeFileSync} from "node:fs";
import {mkdir, readdir, readFile, symlink, writeFile} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {compressSvg} from "../../tools/cli/svg_compressor.js";
import {PROJECT_ROOT, temporaryDirectory} from "./helpers/temp_directory.js";

test("SVG CLI 使用自定义路径，不允许替换当前工作目录", async (t) => {
    const directory = await temporaryDirectory(t);
    const cwd = path.join(directory, "work");
    await mkdir(cwd);
    await mkdir(path.join(directory, "input"));
    await writeFile(path.join(directory, "input", "test.svg"), "<svg/>");
    const run = (output) => spawnSync(process.execPath, [
        path.join(PROJECT_ROOT, "tools/cli/svg_compressor.js"), "-i", "../input", "--output", output, "--temp", "../svg"
    ], {cwd, encoding: "utf8", timeout: 10_000});
    const unsafe = run(".");
    assert.equal(unsafe.status, 1);
    assert.match(unsafe.stderr, /current working directory/u);
    const valid = run("../css");
    assert.equal(valid.status, 0, valid.error?.message ?? valid.stderr);
    assert.match(await readFile(path.join(directory, "css", "icons.css"), "utf8"), /\._test_/u);
    assert.deepEqual(await readdir(path.join(directory, "svg")), ["test.svg"]);
});

test("SVG 工具在创建输入目录前拒绝空路径和不可移植的 CSS 文件名", async (t) => {
    const directory = await temporaryDirectory(t);
    const options = {
        inputDir: path.join(directory, "input"),
        outputDir: path.join(directory, "output-css"),
        tempDir: path.join(directory, "output-svg")
    };
    for (const key of ["inputDir", "outputDir", "tempDir"]) {
        await assert.rejects(compressSvg({...options, [key]: " "}), {code: "INVALID_ARGUMENT"});
    }
    for (const outputCssName of ["", "..", "../icons.css", "icons\\old.css", "com1.css", "aux .css", "a.", "x:y", "字".repeat(86)]) {
        await assert.rejects(compressSvg({...options, outputCssName}), {code: "INVALID_ARGUMENT"});
    }
    assert.deepEqual(await readdir(directory), []);
});

test("SVG 工具拒绝可能清理输入数据的输出路径", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputDir = path.join(directory, "svg-input");
    await mkdir(inputDir, {recursive: true});

    await assert.rejects(
        compressSvg({
            inputDir, outputDir: inputDir, tempDir: path.join(directory, "temp"), logger: () => {
            }
        }),
        {code: "UNSAFE_OUTPUT"}
    );
});

test("第二个目录被外部进程创建时回滚第一个输出并保留新目录", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputDir = path.join(directory, "input");
    const outputDir = path.join(directory, "css");
    const tempDir = path.join(directory, "svg");
    await mkdir(inputDir);
    await mkdir(outputDir);
    await writeFile(path.join(inputDir, "icon.svg"), "<svg/>");
    await writeFile(path.join(outputDir, "old.css"), "旧内容");
    await assert.rejects(compressSvg({
        inputDir, outputDir, tempDir, logger(line) {
            if (line.includes(" DONE ")) {
                mkdirSync(tempDir);
                writeFileSync(path.join(tempDir, "external.svg"), "外部内容");
            }
        }
    }), {code: "OUTPUT_BUSY"});
    assert.equal(await readFile(path.join(outputDir, "old.css"), "utf8"), "旧内容");
    assert.equal(await readFile(path.join(tempDir, "external.svg"), "utf8"), "外部内容");
    assert.deepEqual((await readdir(directory)).sort(), ["css", "input", "svg"]);
});

test("输入为空、无效或发布失败时保留上一批 SVG 产物", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputDir = path.join(directory, "input");
    const outputDir = path.join(directory, "css");
    const tempDir = path.join(directory, "svg");
    const options = {
        inputDir, outputDir, tempDir, logger() {
        }, colors: false
    };
    await mkdir(outputDir);
    const oldCss = path.join(outputDir, "old.css");
    await writeFile(oldCss, "上一批 CSS");
    await assert.rejects(compressSvg(options), {code: "INPUT_CREATED"});
    assert.equal((await compressSvg(options)).totalFiles, 0);
    await writeFile(path.join(inputDir, "broken.svg"), "<svg>");
    await writeFile(path.join(inputDir, "other.svg"), "<html/>");
    await assert.rejects(compressSvg(options), {code: "NO_VALID_SVG"});

    await writeFile(path.join(inputDir, "ok.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h2v2z"/></svg>');
    await assert.rejects(compressSvg({
        ...options, logger(line) {
            // 模拟第二个目标在生成期间被占用，触发第一个目标的回滚。
            if (line.includes(" DONE ")) {
                writeFileSync(tempDir, "外部文件");
            }
        }
    }), {code: "INVALID_OUTPUT_DIRECTORY"});
    assert.equal(await readFile(oldCss, "utf8"), "上一批 CSS");
    assert.equal(await readFile(tempDir, "utf8"), "外部文件");
    assert.deepEqual((await readdir(directory)).sort(), ["css", "input", "svg"]);
});

test("混合输入只统计成功项，并为同名 CSS 选择器分配稳定后缀", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputDir = path.join(directory, "input");
    const outputDir = path.join(directory, "css");
    const tempDir = path.join(directory, "svg");
    await mkdir(inputDir);
    const source = '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="_图层_1"><stop stop-color="red"/></linearGradient></defs><path fill="url(#_图层_1)" d="M0 0h2v2z"/></svg>';
    await writeFile(path.join(inputDir, "a_b.SVG"), source);
    await writeFile(path.join(inputDir, "a b.svg"), source);
    await writeFile(path.join(inputDir, "broken.svg"), "<svg>");
    const options = {
        inputDir, outputDir, tempDir, logger() {
        }, colors: false
    };
    const result = await compressSvg(options);
    assert.equal(result.successCount, 2);
    assert.equal(result.totalFiles, 3);
    assert.equal(result.totalOriginalSize, Buffer.byteLength(source) * 2);
    assert.deepEqual((await readdir(tempDir)).sort(), ["a b.svg", "a_b.SVG"]);
    const svg = await readFile(path.join(tempDir, "a b.svg"), "utf8");
    const referenced = svg.match(/url\(#([^)]*)\)/u)[1];
    assert.ok(svg.includes(`id="${referenced}"`));
    const css = await readFile(result.outputFile, "utf8");
    assert.deepEqual([...css.matchAll(/^(\.[\w-]+) \{/gmu)].map((match) => match[1]), ["._a_b_", "._a_b_2_"]);
    await assert.rejects(compressSvg({...options, outputCssName: "../escape.css"}), /a single filename/u);
    assert.equal(await readFile(result.outputFile, "utf8"), css);
});

test("SVG processing rejects invalid UTF-8 and preserves selector order across CSS batches", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputDir = path.join(directory, "icons");
    const outputDir = path.join(directory, "css");
    const tempDir = path.join(directory, "svg");
    await mkdir(inputDir);
    const options = {inputDir, outputDir, tempDir, logger() {}};
    await writeFile(path.join(inputDir, "broken.svg"), Buffer.concat([
        Buffer.from("<svg><text>"), Buffer.from([0xff]), Buffer.from("</text></svg>")
    ]));
    await assert.rejects(compressSvg(options), {code: "NO_VALID_SVG"});
    const files = ["a b.svg", "a b_2.svg", "a+b.svg", "a-b.svg", "a_b.svg"];
    for (const name of files) {
        await writeFile(path.join(inputDir, name), `<svg><text>${name}${"X".repeat(12000)}</text></svg>`);
    }
    const result = await compressSvg(options);
    assert.equal(result.successCount, files.length);
    const css = await readFile(result.outputFile, "utf8");
    const rules = [...css.matchAll(/\._([\w-]+)_ \{[^}]*base64,([^)]+)/gu)];
    assert.deepEqual(rules.map((match) => match[1]), ["a_b", "a_b_2", "a_b_3", "a-b", "a_b_4"]);
    for (const [index, name] of files.entries()) {
        assert.equal(Buffer.from(rules[index][2], "base64").toString(), await readFile(path.join(tempDir, name), "utf8"));
    }
});

test("SVG 工具检查路径别名所指向的实际输入与输出目录", async (t) => {
    const directory = await temporaryDirectory(t);
    const shared = path.join(directory, "shared");
    const alias = path.join(directory, "alias");
    await mkdir(shared);
    await symlink(shared, alias, "junction");
    const inputDir = path.join(alias, "input");
    await mkdir(inputDir);
    await assert.rejects(compressSvg({inputDir, outputDir: shared, tempDir: path.join(directory, "tmp")}),
        {code: "UNSAFE_OUTPUT"});
    await assert.rejects(compressSvg({inputDir, outputDir: path.join(alias, "out"), tempDir: path.join(shared, "out")}),
        {code: "UNSAFE_OUTPUT"});
});

test("SVG 工具会输出优化文件和 Base64 CSS", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputDir = path.join(directory, "input");
    const outputDir = path.join(directory, "output-css");
    const tempDir = path.join(directory, "output-svg");
    await mkdir(inputDir, {recursive: true});
    await writeFile(path.join(inputDir, "9 icon.svg"), `<?xml version="1.0"?>
<svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" data-name="icon">
    <!-- comment --><text x="1" y="12">A</text><path id="unused" fill="#ff0000" d="M0 0h24v24H0z"/>
</svg>`, "utf8");

    const logs = [];
    const result = await compressSvg({inputDir, outputDir, tempDir, logger: (line) => logs.push(line), colors: false});
    assert.equal(result.totalFiles, 1);
    assert.equal(result.successCount, 1);
    assert.match(logs.join("\n"), /Font detected/u);

    const optimized = await readFile(path.join(tempDir, "9 icon.svg"), "utf8");
    assert.doesNotMatch(optimized, /<\?xml|<!--|data-name=/u);
    const css = await readFile(path.join(outputDir, "icons.css"), "utf8");
    assert.match(css, /\.__9_icon_ \{/u);
    assert.match(css, /height: 5dvmin/u);
    assert.match(css, /content: url\(data:image\/svg\+xml;base64,/u);
});
