import {copyFile, mkdir, readFile, realpath, stat, writeFile} from "node:fs/promises";
import path from "node:path";
import {readReleases} from "../server/releases.js";
import {isEntryPoint, isPortableFilename, PROJECT_ROOT, withStagedDirectories} from "../shared/filesystem.js";
import {PAGES_CONFIG} from "../shared/tool_config.js";

// 固定资源不包含工作台脚本。安装包单独按发布信息选择，避免复制整个 dist 目录。
const publicFiles = [
    "assets/images/icons/logo.png",
    "assets/ui/styles/shared.css",
    "assets/ui/styles/portal.css",
    "assets/ui/fonts/SourceCodePro-Regular.ttf",
    "assets/ui/fonts/SourceCodePro-Bold.ttf",
    "assets/ui/fonts/LXGWWenKaiMono-Regular.ttf",
    "assets/ui/fonts/LXGWWenKaiMono-Medium.ttf",
    "src/.nojekyll"
];
const readOnlyDirectories = ["src", "assets", "dist"].map((name) => path.join(PROJECT_ROOT, name));

function invalidResource(file) {
    return Object.assign(new Error(`Invalid Pages resource: ${file}`), {code: "INVALID_PAGE_RESOURCE"});
}

async function sourceFile(file) {
    const source = path.join(PROJECT_ROOT, file);
    if (path.relative(source, await realpath(source)) !== "" || !(await stat(source)).isFile()) {
        throw invalidResource(file);
    }
    return source;
}

function renderPortal(template, {web, installers}) {
    let html = template.replaceAll(/<!--#local-->[\s\S]*?<!--\/local-->/gu, "")
        .replaceAll(/<span data-version="(\w+)">[^<]*<\/span>/gu, (label, key) => {
            if (key !== "web" && !installers[key]) return label;
            const version = key === "web" ? web : installers[key].version;
            return version ? `${version} · ` : "";
        });
    for (const [platform, {name}] of Object.entries(installers)) {
        const file = `dist/${name}`;
        const marker = `data-download="${platform}"`;
        html = html.replace(`${marker} aria-disabled="true"`, `${marker} href="./${file}" download="${name}"`);
    }
    if (/<!--[#/]local-->|<script\b|#development|data-panel="development"/u.test(html)) {
        throw new Error("The static release page contains local content.");
    }
    return html;
}

// 拆分器写出相对的 js/ 和 css/ 引用。只发布入口实际使用的文件，不递归复制工作目录。
function appFiles(html) {
    const files = new Set();
    for (const [, ref] of html.matchAll(/\b(?:src|href)=["'](?!data:)([^"']+)["']/giu)) {
        const file = decodeURIComponent(ref).replace(/^\.\//u, "");
        const [directory, name] = file.split("/");
        if (!/^(?:js\/[^/]+\.js|css\/[^/]+\.css)$/u.test(file) || name.startsWith(".") || !isPortableFilename(name)) {
            throw invalidResource(ref);
        }
        files.add(`src/${directory}/${name}`);
    }
    return files;
}

export async function buildPages({outputDir = PAGES_CONFIG.outputDir, force = false} = {}) {
    await withStagedDirectories([outputDir], {force, readOnlyDirectories}, async ([stage]) => {
        const template = await readFile(await sourceFile("index.html"), "utf8");
        const app = await readFile(await sourceFile("src/index.html"), "utf8");
        const releases = await readReleases(PROJECT_ROOT, {releaseOnly: true});
        const html = renderPortal(template, releases);
        const downloads = Object.values(releases.installers).map(({name}) => `dist/${name}`);
        const files = [...publicFiles, ...appFiles(app), ...downloads];
        for (const directory of new Set(files.map((file) => path.dirname(file)))) {
            await mkdir(path.join(stage, directory), {recursive: true});
        }
        for (const file of files) {
            await copyFile(await sourceFile(file), path.join(stage, file));
        }
        await writeFile(path.join(stage, "src/index.html"), app, "utf8");
        await writeFile(path.join(stage, "index.html"), html, "utf8");
    });
    return outputDir;
}

async function runCli() {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== "--force")) {
        throw new Error("Usage: npm run build:pages [-- --force]");
    }
    const output = await buildPages({force: args.includes("--force")});
    console.log(`Pages site ready at ${output}`);
}

if (isEntryPoint(import.meta)) {
    runCli().catch((error) => {
        console.error(`${error.code || "Error"}: ${error.message}`);
        process.exitCode = 1;
    });
}
