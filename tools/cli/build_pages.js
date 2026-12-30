import {cp, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {readReleases} from "../server/releases.js";
import {isEntryPoint, PROJECT_ROOT, withStagedDirectories} from "../shared/filesystem.js";
import {PAGES_CONFIG} from "../shared/tool_config.js";

// 静态主页沿用本地的发布界面。仅复制网页运行所需的文件，不打包工作台脚本和安装包。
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
    const {web} = await readReleases(PROJECT_ROOT, {releaseOnly: true});
    const html = template.replaceAll(/<!--#local-->[\s\S]*?<!--\/local-->/gu, "")
        .replace('<span data-version="web"></span>', web ? `${web} · ` : "");
    if (/<!--[#/]local-->|<script\b|#development|data-panel="development"/u.test(html)) {
        throw new Error("The static release page contains local content.");
    }
    await withStagedDirectories([outputDir], {force, inputPath: path.join(PROJECT_ROOT, "src")}, async ([stage]) => {
        for (const file of publicFiles) {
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
