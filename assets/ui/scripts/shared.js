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

    function setWorkspaceTarget(busy) {
        // 保留正在运行的任务和日志，空闲时仍走站内导航。
        const link = document.querySelector("[data-workspace]");
        link.target = busy ? "_blank" : "_self";
        link.textContent = busy ? "Workspace ↗" : "Workspace";
        link.ariaLabel = busy ? "Workspace (opens in a new tab)" : "Workspace";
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
                const message = signal.aborted ? "The tool request timed out." : "Could not connect to the service or read its response.";
                const error = new Error(message, {cause});
                error.code = signal.aborted ? "TIMEOUT" : "NETWORK_ERROR";
                throw error;
            }
        }
        if (!response.ok || body?.ok !== true || (isTool && !validToolResult(url, body))) {
            const fallback = response.ok ? "Invalid response from the tools API." : `Request failed with HTTP ${response.status}`;
            const error = new Error(typeof body?.error === "string" ? body.error : fallback);
            error.status = response.status;
            error.code = body?.ok === false ? body.code : "INVALID_RESPONSE";
            error.logs = Array.isArray(body?.logs) ? body.logs.filter((line) => typeof line === "string") : [];
            throw error;
        }
        return body;
    }

    function validToolResult(url, {result, logs}) {
        if (!result || typeof result !== "object" || Array.isArray(result)
            || !Array.isArray(logs) || !logs.every((line) => typeof line === "string")) {
            return false;
        }
        const count = (value) => Number.isSafeInteger(value) && value >= 0;
        if (url === "/api/tools/reverse-build") {
            return count(result.cssCount) && count(result.jsCount);
        }
        if (url === "/api/tools/svg-compressor") {
            return count(result.totalFiles) && count(result.successCount) && result.successCount <= result.totalFiles;
        }
        return true;
    }

    window.WhalgebraUI = {ready, setStatus, setWorkspaceTarget, requestJson, createSpan, readSetting, saveSetting};
})();
