(() => {
    "use strict";

    const ready = (callback) => {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", callback, {once: true});
            return;
        }
        callback();
    };

    function createSpan(text, className = "") {
        const span = document.createElement("span");
        span.className = className;
        span.textContent = text;
        return span;
    }

    const SETTINGS_PREFIX = "whalgebra.workbench.";

    function readSetting(key, fallback) {
        try {
            const value = JSON.parse(window.localStorage.getItem(SETTINGS_PREFIX + key));
            return typeof value === typeof fallback ? value : fallback;
        } catch {
            // 存储不可用或单项数据损坏时，保留该项的页面默认值。
            return fallback;
        }
    }

    function saveSetting(key, value) {
        try {
            window.localStorage.setItem(SETTINGS_PREFIX + key, JSON.stringify(value));
        } catch {
            // 浏览器禁用存储或空间不足时，仍可在当前页面使用工具。
        }
    }

    function disableLinks(links) {
        links.forEach((element) => {
            element.removeAttribute("href");
            element.setAttribute("aria-disabled", "true");
            element.setAttribute("tabindex", "-1");
        });
    }

    function setStatus(element, state, message) {
        if (!element) {
            return;
        }
        element.dataset.state = state;
        const text = element.querySelector("[data-status-text]");
        if (text && message) {
            text.textContent = message;
        }
    }

    const STATUS_TIMEOUT_MS = 5_000;
    const TOOL_TIMEOUT_MS = 120_000;

    async function requestJson(url, options = {}) {
        const isTool = options.method === "POST";
        const signal = options.signal ?? AbortSignal.timeout(isTool ? TOOL_TIMEOUT_MS : STATUS_TIMEOUT_MS);
        let response;
        let body;
        try {
            response = await fetch(url, {...options, signal, mode: "same-origin", redirect: "error"});
            body = await response.json();
        } catch (cause) {
            if (signal.aborted && signal.reason?.name !== "TimeoutError") {
                throw signal.reason;
            }
            if (signal.aborted || !response || cause?.name !== "SyntaxError") {
                const message = signal.aborted ? "工具服务响应超时。" : "无法连接工具服务或读取响应。";
                const error = new Error(message, {cause});
                error.code = signal.aborted ? "TIMEOUT" : "NETWORK_ERROR";
                throw error;
            }
        }
        const hasToolResult = body?.result && typeof body.result === "object" && !Array.isArray(body.result)
            && Array.isArray(body.logs);
        if (!response.ok || body?.ok !== true || (isTool && !hasToolResult)) {
            const fallback = response.ok ? "工具 API 返回了无效响应。" : `请求失败：HTTP ${response.status}`;
            const error = new Error(typeof body?.error === "string" ? body.error : fallback);
            error.status = response.status;
            error.code = body?.ok === false ? body.code : "INVALID_RESPONSE";
            error.logs = Array.isArray(body?.logs) ? body.logs : [];
            throw error;
        }
        return body;
    }

    async function updateServiceStatus(root = document) {
        const status = root.querySelector("[data-service-status]");
        if (!status) {
            return;
        }
        if (window.location.protocol === "file:") {
            root.body.classList.add("environment-file");
            disableLinks(root.querySelectorAll("[data-server-only]"));
            setStatus(status, "warning", "当前为文件预览模式");
            return;
        }
        try {
            await requestJson("/api/tools/status");
            setStatus(status, "ready", "本地服务与工具 API 已连接");
        } catch (error) {
            if (error.code === "TOOLS_DISABLED_IN_LAN") {
                disableLinks(root.querySelectorAll("[data-server-only=tool]"));
                setStatus(status, "warning", "局域网预览模式，构建和压缩工具已禁用");
                return;
            }
            setStatus(status, "warning", "页面可用，但工具 API 未连接");
        }
    }

    window.WhalgebraUI = {ready, setStatus, requestJson, createSpan, readSetting, saveSetting};
    ready(() => updateServiceStatus());
})();
