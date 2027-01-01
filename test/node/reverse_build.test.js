import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdir, readdir, readFile, rename, symlink, writeFile} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {dedent, reverseBuild} from "../../tools/cli/reverse_build.js";
import {assertSafeOutputPaths, withStagedDirectories} from "../../tools/shared/filesystem.js";
import {PROJECT_ROOT, temporaryDirectory} from "./helpers/temp_directory.js";

test("逆向构建 CLI 取消时保留旧目录，确认后采用明确指定的输入、输出和缩进选项", async (t) => {
    const directory = await temporaryDirectory(t);
    await mkdir(path.join(directory, "preview"));
    const html = path.join(directory, "preview", "index.html");
    await writeFile(html, "旧内容");
    await writeFile(path.join(directory, "input.html"), '<script id="main">  run()  </script>');
    const command = [path.join(PROJECT_ROOT, "tools/cli/reverse_build.js"), "input.html", "-o", "preview", "--no-dedent"];
    for (const input of ["n\n", "y\n"]) {
        const run = spawnSync(process.execPath, command, {cwd: directory, input, encoding: "utf8", timeout: 10_000});
        assert.equal(run.status, 0, run.error?.message ?? run.stderr);
        if (input === "n\n") {
            assert.equal(await readFile(html, "utf8"), "旧内容");
        }
    }
    assert.equal(await readFile(path.join(directory, "preview", "js", "main.js"), "utf8"), "  run()  ");
});

test("去缩进只移除非空行的公共空白前缀并归一化换行", () => {
    assert.equal(dedent("\t  a\r\n \r\t   b\n"), "a\n \n b\n");
    assert.equal(dedent("  a\r\n\tb"), "  a\n\tb");
    assert.equal(dedent("   \r\n\t"), "   \n\t");
    assert.equal(dedent("a\n  b"), "a\n  b");
});

test("重复标签名跳过显式序号，保留不同内容并避开设备文件名", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputFile = path.join(directory, "single.html");
    const outputDir = path.join(directory, "out");
    const ids = ["app", "app_1", "app", "app", "app_1", "CON", "lpt¹.txt"];
    await writeFile(inputFile, ids.map((id, i) => `<script id="${id}">${i}</script>`).join(""));
    const {outputHtmlPath, jsCount} = await reverseBuild({
        inputFile, outputDir, logger() {
        }
    });
    assert.equal(jsCount, ids.length);
    const html = await readFile(outputHtmlPath, "utf8");
    const names = [...html.matchAll(/src="\.\/js\/([^"]+)"/gu)].map((match) => match[1]);
    assert.deepEqual(names.slice(0, 5), ["app.js", "app_1.js", "app_2.js", "app_3.js", "app_1_1.js"]);
    assert.equal(names.length, ids.length);
    for (const [i, name] of names.entries()) {
        if (i >= 5) {
            assert.match(name, /^extracted_[a-f0-9]{8}\.js$/u);
        }
        assert.equal(await readFile(path.join(outputDir, "js", name), "utf8"), String(i));
    }
});

test("构建拒绝空输出、整体替换项目 tmp 和字符串覆盖标记", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputFile = path.join(directory, "single.html");
    const outputDir = path.join(directory, "output");
    await writeFile(inputFile, "<script>1</script>");
    await mkdir(outputDir);
    assert.throws(() => assertSafeOutputPaths([path.join(PROJECT_ROOT, "tmp")]), {code: "UNSAFE_OUTPUT"});
    await assert.rejects(reverseBuild({inputFile, outputDir: "  "}), {code: "INVALID_ARGUMENT"});
    await assert.rejects(reverseBuild({inputFile, outputDir, force: "false"}), {code: "INVALID_ARGUMENT"});
    assert.deepEqual(await readdir(outputDir), []);
});

test("并发发布隔离同一目录、嵌套目录和路径别名，失败后可立即重试", async (t) => {
    const directory = await temporaryDirectory(t);
    const parent = path.join(directory, "parent");
    const output = path.join(parent, "out");
    const alias = path.join(directory, "alias");
    const input = path.join(directory, "input");
    const inputFile = path.join(input, "single.html");
    const otherFile = path.join(directory, "other.html");
    await mkdir(parent);
    await symlink(parent, alias, "junction");
    await mkdir(input);
    await writeFile(inputFile, "<script>1</script>");
    await writeFile(otherFile, "<style>body{}</style>");
    const options = {
        inputFile: otherFile, force: true, logger() {
        }
    };
    await assert.rejects(withStagedDirectories([output], {inputPath: inputFile}, async () => {
        for (const outputDir of [output, parent, path.join(output, "sub"), path.join(alias, "out"), input]) {
            await assert.rejects(reverseBuild({...options, outputDir}), {code: "OUTPUT_BUSY"});
        }
        await reverseBuild({...options, outputDir: path.join(parent, "independent")});
        throw new Error("测试中断发布");
    }), /测试中断发布/u);
    await reverseBuild({...options, outputDir: output});
    assert.deepEqual((await readdir(parent)).sort(), ["independent", "out"]);
    assert.equal(await readFile(inputFile, "utf8"), "<script>1</script>");
});

test("生成期间父目录链接被重定向时不替换任一目标", async (t) => {
    const directory = await temporaryDirectory(t);
    const first = path.join(directory, "first");
    const second = path.join(directory, "second");
    const alias = path.join(directory, "alias");
    await mkdir(first);
    await mkdir(second);
    await symlink(first, alias, "junction");
    await assert.rejects(withStagedDirectories([path.join(alias, "out")], {force: true}, async () => {
        await rename(alias, path.join(directory, "old-alias"));
        await symlink(second, alias, "junction");
    }), {code: "UNSAFE_OUTPUT"});
    assert.deepEqual(await readdir(first), []);
    assert.deepEqual(await readdir(second), []);
});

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
    await assert.rejects(reverseBuild({
        ...options, inputFile, logger(line) {
            if (line.includes("[CSS]")) {
                throw new Error("测试中断提取");
            }
        }
    }), /测试中断提取/u);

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
    const result = await reverseBuild({
        inputFile, outputDir, noDedent: true, logger() {
        }
    });
    assert.equal(result.cssCount, 1);
    assert.equal(result.jsCount, 2);
    const html = await readFile(result.outputHtmlPath, "utf8");
    assert.ok(html.startsWith(untouched));
    assert.match(html, /src="\.\/js\/a%23b\.js"/u);
    assert.match(html, /src="\.\/js\/extracted_[a-f0-9]{8}\.js"/u);
    assert.match(html, /media="screen and \(width &gt; 0px\)"/u);
    assert.equal((await readFile(path.join(outputDir, "js", "a#b.js"), "utf8")).replaceAll("\r\n", "\n"), script);
});

test("Blank, truncated UTF-8 and LFS placeholder inputs cannot replace a working build", async (t) => {
    const directory = await temporaryDirectory(t);
    const inputFile = path.join(directory, "input.html");
    const outputDir = path.join(directory, "out");
    await mkdir(outputDir);
    const previous = path.join(outputDir, "index.html");
    await writeFile(previous, "keep");
    for (const source of ["", " \t\r\n", Buffer.from([60, 0xe2, 0x82]), "version https://git-lfs.github.com/spec/v1\n"]) {
        await writeFile(inputFile, source);
        await assert.rejects(reverseBuild({inputFile, outputDir, force: true, logger() {}}), {code: "INVALID_INPUT_FILE"});
        assert.equal(await readFile(previous, "utf8"), "keep");
        assert.deepEqual((await readdir(directory)).sort(), ["input.html", "out"]);
    }
});

test("逆向构建识别以双点开头的普通子目录，并保护现有的普通文件", async (t) => {
    const directory = await temporaryDirectory(t);
    const nested = path.join(directory, "..data");
    await mkdir(nested);
    const inputFile = path.join(nested, "input.html");
    await writeFile(inputFile, "<style>body{}</style>");
    const options = {
        inputFile, force: true, logger() {
        }
    };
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
