import {cp, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {readReleases} from "../server/releases.js";
import {isEntryPoint, PROJECT_ROOT, withStagedDirectories} from "../shared/filesystem.js";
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
    "src"
];

export async function buildPages({outputDir = PAGES_CONFIG.outputDir, force = false} = {}) {
    const template = await readFile(path.join(PROJECT_ROOT, "index.html"), "utf8");
    const {web, installers} = await readReleases(PROJECT_ROOT, {releaseOnly: true});
    const files = [...publicFiles];
    let html = template.replaceAll(/<!--#local-->[\s\S]*?<!--\/local-->/gu, "")
        .replaceAll(/<span data-version="(\w+)">[^<]*<\/span>/gu, (label, key) => {
            if (key !== "web" && !installers[key]) return label;
            const version = key === "web" ? web : installers[key].version;
            return version ? `${version} · ` : "";
        });
    for (const [platform, {name}] of Object.entries(installers)) {
        const file = `dist/${name}`;
        const marker = `data-download="${platform}"`;
        files.push(file);
        html = html.replace(`${marker} aria-disabled="true"`, `${marker} href="./${file}" download="${name}"`);
    }
    if (/<!--[#/]local-->|<script\b|#development|data-panel="development"/u.test(html)) {
        throw new Error("The static release page contains local content.");
    }
    await withStagedDirectories([outputDir], {force, inputPath: path.join(PROJECT_ROOT, "src")}, async ([stage]) => {
        for (const file of files) {
            await cp(path.join(PROJECT_ROOT, file), path.join(stage, file), {recursive: true});
        }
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
