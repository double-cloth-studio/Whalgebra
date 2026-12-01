import assert from "node:assert/strict";
import {mkdir, readdir, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {reverseBuild} from "../../tools/cli/reverse_build.js";
import {temporaryDirectory} from "./helpers/temp_directory.js";

test("逆向构建会提取有效的内联 CSS 和 JavaScript", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputFile = path.join(directory, "single.html");
    const outputDir = path.join(directory, "output");
    await writeFile(inputFile, `<!doctype html>
<html><head>
    <style id="theme" media="screen">
        body { color: red; }
    </style>
    <style id="theme">p { margin: 0; }</style>
    <script src="./external.js"></script>
    <script type="application/json">{"skip": true}</script>
    <script id="app" type="module">
        const template = '<style id="not-a-tag">.ignored { color: blue; }</style>';
        console.log("ok");
    </script>
</head><body></body></html>`, "utf8");
    await mkdir(outputDir);
    await writeFile(path.join(outputDir, "old.txt"), "旧产物", "utf8");

    const result = await reverseBuild({
        inputFile, outputDir, force: true, logger: () => {
        }
    });
    assert.equal(result.cssCount, 2);
    assert.equal(result.jsCount, 1);
    assert.deepEqual((await readdir(directory)).sort(), ["output", "single.html"]);
    assert.deepEqual((await readdir(outputDir)).sort(), [".nojekyll", "css", "index.html", "js"]);
    assert.deepEqual((await readdir(path.join(outputDir, "css"))).sort(), ["theme.css", "theme_1.css"]);
    assert.deepEqual(await readdir(path.join(outputDir, "js")), ["app.js"]);
    assert.equal(await readFile(path.join(outputDir, "css", "theme.css"), "utf8"), "body { color: red; }");

    const html = await readFile(path.join(outputDir, "index.html"), "utf8");
    assert.match(html, /<link rel="stylesheet" href="\.\/css\/theme\.css" media="screen">/u);
    assert.match(html, /<script src="\.\/external\.js"><\/script>/u);
    assert.match(html, /<script type="application\/json">\{"skip": true\}<\/script>/u);
    assert.match(html, /src="\.\/js\/app\.js"/u);
    assert.equal((await readFile(path.join(outputDir, "js", "app.js"), "utf8")).replaceAll("\r\n", "\n"), `const template = '<style id="not-a-tag">.ignored { color: blue; }</style>';
console.log("ok");`);
});

test("强制逆向构建在输入无效或提取失败时保留旧产物", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputDir = path.join(directory, "input-dir");
    const inputFile = path.join(directory, "single.html");
    const outputDir = path.join(directory, "output");
    const oldFile = path.join(outputDir, "index.html");
    await mkdir(inputDir);
    await mkdir(outputDir);
    await writeFile(oldFile, "旧产物", "utf8");
    await writeFile(inputFile, "<style>body{}</style>", "utf8");

    const options = {
        outputDir, force: true, logger: () => {
        }
    };
    await assert.rejects(reverseBuild({...options, inputFile: path.join(directory, "missing.html")}), {
        code: "INPUT_NOT_FOUND"
    });
    await assert.rejects(reverseBuild({...options, inputFile: inputDir}), {code: "INVALID_INPUT_FILE"});
    await assert.rejects(reverseBuild({...options, inputFile, logger(line) {
        if (line.includes("[CSS]")) throw new Error("测试中断提取");
    }}), /测试中断提取/u);

    assert.equal(await readFile(oldFile, "utf8"), "旧产物");
    assert.deepEqual(await readdir(outputDir), ["index.html"]);
    assert.deepEqual((await readdir(directory)).sort(), ["input-dir", "output", "single.html"]);
});

test("拆分时区分属性、注释与原文元素，保留显式缩进和可访问的资源地址", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputFile = path.join(directory, "single.html");
    const outputDir = path.join(directory, "output");
    const untouched = `<!-- <script> -->
<textarea><script>示例</script></textarea>
<title><style>示例</style></title>
<template><template><script>不执行</script></template><style>模板样式</style></template>
<div title="<style>示例</style>"></div>
<script src>无效外部地址</script><script src="">同上</script>
<style type="text/less">.example {}</style>`;
    const script = '\n    const example = "<!--";\n';
    await writeFile(inputFile, untouched + `<script data-note="a > b src=ignored" id="a#b">${script}</script>
<style media="screen and (width &gt; 0px)">body{}</style><script id="${"a".repeat(300)}">1</script>`);
    const result = await reverseBuild({inputFile, outputDir, noDedent: true, logger() {}});
    assert.equal(result.cssCount, 1);
    assert.equal(result.jsCount, 2);
    const html = await readFile(result.outputHtmlPath, "utf8");
    assert.ok(html.startsWith(untouched));
    assert.match(html, /src="\.\/js\/a%23b\.js"/u);
    assert.match(html, /src="\.\/js\/extracted_[a-f0-9]{8}\.js"/u);
    assert.match(html, /media="screen and \(width &gt; 0px\)"/u);
    assert.equal((await readFile(path.join(outputDir, "js", "a#b.js"), "utf8")).replaceAll("\r\n", "\n"), script);
});

test("逆向构建识别以双点开头的普通子目录，并保护现有的普通文件", async (t) => {
    const directory = await temporaryDirectory(t);
    const nested = path.join(directory, "..data");
    await mkdir(nested);
    const inputFile = path.join(nested, "input.html");
    await writeFile(inputFile, "<style>body{}</style>");
    const options = {inputFile, force: true, logger() {}};
    await assert.rejects(reverseBuild({...options, outputDir: directory}), {code: "UNSAFE_OUTPUT"});
    const outputFile = path.join(directory, "keep.txt");
    await writeFile(outputFile, "保留内容");
    await assert.rejects(reverseBuild({...options, outputDir: outputFile}), {code: "INVALID_OUTPUT_DIRECTORY"});
    assert.equal(await readFile(outputFile, "utf8"), "保留内容");
});

test("逆向构建拒绝可能清理输入数据的输出路径", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputFile = path.join(directory, "inside.html");
    await writeFile(inputFile, "<style>body{}</style>", "utf8");

    await assert.rejects(
        reverseBuild({
            inputFile, outputDir: directory, force: true, logger: () => {
            }
        }),
        {code: "UNSAFE_OUTPUT"}
    );
});
