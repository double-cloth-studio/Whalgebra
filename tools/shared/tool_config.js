import path from "node:path";
import {PROJECT_ROOT} from "./filesystem.js";

export const PAGES_CONFIG = Object.freeze({
    outputDir: path.join(PROJECT_ROOT, "tmp", "pages")
});

// 静态站点和仅发布服务共用主页资源清单，服务脚本不随 Pages 发布。
export const PORTAL_ASSETS = Object.freeze([
    "assets/images/icons/logo.png",
    "assets/ui/styles/shared.css",
    "assets/ui/styles/portal.css",
    "assets/ui/fonts/SourceCodePro-Regular.ttf",
    "assets/ui/fonts/SourceCodePro-Bold.ttf",
    "assets/ui/fonts/LXGWWenKaiMono-Regular.ttf",
    "assets/ui/fonts/LXGWWenKaiMono-Medium.ttf"
]);

// 服务器校验请求时只需要默认路径，不应为此加载 SVG 优化器。
export const REVERSE_CONFIG = Object.freeze({
    DEFAULT_INPUT_FILE: path.join(PROJECT_ROOT, "dist", "Whalgebra.html"),
    DEFAULT_OUTPUT_DIR: path.join(PROJECT_ROOT, "src"),
    ENCODING: "utf8",
    CSS_DIR_NAME: "css",
    JS_DIR_NAME: "js"
});

export const SVG_CONFIG = Object.freeze({
    inputDir: path.join(PROJECT_ROOT, "tmp", "input"),
    outputDir: path.join(PROJECT_ROOT, "tmp", "output-css"),
    tempDir: path.join(PROJECT_ROOT, "tmp", "output-svg"),
    outputCssName: "icons.css",
    defaultHeight: "5dvmin"
});
