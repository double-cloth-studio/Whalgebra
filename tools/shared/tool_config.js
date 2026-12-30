import path from "node:path";
import {PROJECT_ROOT} from "./filesystem.js";

export const PAGES_CONFIG = Object.freeze({
    outputDir: path.join(PROJECT_ROOT, "tmp", "pages")
});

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
