import path from "node:path";
import {isSameOrAncestor, PROJECT_ROOT, resolvePhysicalPath, resolveProjectPath} from "../shared/filesystem.js";
import {matchInstaller} from "./releases.js";

const PROJECT = resolvePhysicalPath(PROJECT_ROOT);
const LAN_DIRECTORIES = ["assets", "src", "test/web", "test/browser", "test/cases", "tools/web"];
const LAN_FILES = new Set(["", "index.html", "dist/Whalgebra.html"]);
const RELEASE_FILES = new Set([
    "", "index.html", "assets/images/icons/logo.png",
    "assets/ui/scripts/shared.js", "assets/ui/scripts/portal.js",
    "assets/ui/styles/shared.css", "assets/ui/styles/portal.css"
]);

export function isProjectRoot(root) {
    return path.relative(PROJECT, root) === "";
}

export function isLocalHost(request) {
    const host = request.headers.host?.toLowerCase();
    const port = request.socket.localPort;
    // 本机服务只接受自己的地址和实际监听端口，不能靠请求方提供的 Host 推断可信来源。
    return ["localhost", "127.0.0.1", "[::1]"].some((name) =>
        host === `${name}:${port}` || (port === 80 && host === name));
}

export function isSameOrigin({headers, socket}) {
    // 仅在本机 Host 校验通过后调用。浏览器序列化 Origin 时省略默认端口。
    if (headers.origin === undefined) {
        return true;
    }
    const host = headers.host.toLowerCase();
    const origin = headers.origin.toLowerCase();
    if (socket.localPort !== 80) {
        return origin === `http://${host}`;
    }
    return origin.replace(/:80$/u, "") === `http://${host.replace(/:80$/u, "")}`;
}

function isPrivateSegment(segment) {
    return /\.env$/iu.test(segment)
        || /^\.(?:git|svn|hg|idea|vscode|codex|ssh|aws|npmrc|venv|env\..*|whalgebra-build-.*)$/iu.test(segment);
}

export function canServe(root, target, lanPreview, releaseOnly = false) {
    if (!isSameOrAncestor(root, target)) {
        return false;
    }
    const segments = path.relative(root, target).split(path.sep);
    if (segments.some((segment) => isPrivateSegment(segment) || ((lanPreview || releaseOnly) && segment.startsWith(".")))) {
        return false;
    }
    const relative = segments.join("/");
    if (releaseOnly) {
        return RELEASE_FILES.has(relative) || !!matchInstaller(relative)
            || relative === "src" || relative.startsWith("src/") || relative.startsWith("assets/ui/fonts/");
    }
    if (!lanPreview || !isProjectRoot(root)) {
        return true;
    }
    return LAN_FILES.has(relative) || !!matchInstaller(relative) || LAN_DIRECTORIES.some((directory) =>
        relative === directory || relative.startsWith(`${directory}/`));
}

export function resolveWebToolPath(value, fallback, directories, message) {
    if (value !== undefined && (typeof value !== "string" || !value.trim() || /[\x00-\x1f]/u.test(value))) {
        throw Object.assign(new Error("路径字段必须是非空字符串且不能包含控制字符。"), {code: "INVALID_ARGUMENT"});
    }
    const resolved = resolveProjectPath(value, fallback);
    const relative = path.relative(PROJECT_ROOT, resolved);
    const denied = () => Object.assign(new Error(message), {code: "PATH_NOT_ALLOWED"});
    if (relative.split(path.sep).some(isPrivateSegment)) {
        throw denied();
    }
    // 不跟随许可目录自身的链接来计算边界，否则目录被重定向后会扩大可写范围。
    const physical = resolvePhysicalPath(resolved);
    if (path.relative(PROJECT, physical).split(path.sep).some(isPrivateSegment)
        || !directories.some((directory) => isSameOrAncestor(directory, resolved)
            && isSameOrAncestor(path.resolve(PROJECT, path.relative(PROJECT_ROOT, directory)), physical))) {
        throw denied();
    }
    return resolved;
}
