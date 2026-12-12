WhalgebraUI.ready(() => {
    "use strict";

    const form = document.querySelector("[data-tool-form]");
    const log = document.querySelector("[data-tool-log]");
    const status = document.querySelector("[data-tool-status]");
    const submitButton = form?.querySelector('button[type="submit"]');
    const retryButton = form?.querySelector('[data-action="retry"]');

    if (!form || !log || !status || !submitButton || !retryButton) {
        return;
    }

    const logger = WhalgebraUI.createLogConsole(log);

    // 两个工具都有 outputDir，按接口隔离设置，避免恢复到另一工具的输出目录。
    form.querySelectorAll("input[name]").forEach((input) => {
        const key = `${form.dataset.endpoint}.${input.name}`;
        const checkbox = input.type === "checkbox";
        const property = checkbox ? "checked" : "value";
        input[property] = WhalgebraUI.readSetting(key, input[property]);
        input.addEventListener(checkbox ? "change" : "input", () => {
            WhalgebraUI.saveSetting(key, input[property]);
        });
    });

    function createPayload() {
        const payload = Object.fromEntries(new FormData(form).entries());
        form.querySelectorAll('input[type="checkbox"][name]').forEach((checkbox) => {
            payload[checkbox.name] = checkbox.checked;
        });
        return payload;
    }

    function classifyLogLine(line) {
        // 按工具的行首标识分类，避免路径中的 failed.svg、[WARN] 等名称改变日志级别。
        if (/^(?:\[(?:error|err|!!)\]|\d+\s+FAIL\b)/iu.test(line)) {
            return {tag: "ERR", level: "error"};
        }
        if (/^(?:\[WARN\]|无法清理)/iu.test(line)) {
            return {tag: "WARN", level: "warn"};
        }
        if (/^(?:\d+\s+DONE\b|Success!|== BUILD SUCCESSFUL)/iu.test(line)) {
            return {tag: "OK", level: "success"};
        }
        if (/^(?:-\s+)?(?:\[(?:CSS|JS)\]|Processing|Output|Input|Target|Time|Status|Saved|Temp|Stats|Total Size)/iu.test(line)) {
            return {tag: "INFO", level: "info"};
        }
        return {tag: "SYS", level: "sys"};
    }

    function renderLogLines(lines, fallback) {
        log.replaceChildren();
        const visibleLines = lines.filter((line) => line !== null && line !== undefined);
        if (visibleLines.length === 0) {
            logger.addLog("SYS", fallback, "sys");
            return;
        }

        visibleLines.forEach((line) => {
            const text = String(line).trim();
            if (text === "" || /^[-=]{8,}$/u.test(text)) {
                logger.addDivider();
                return;
            }
            const {tag, level} = classifyLogLine(text);
            logger.addLog(tag, text.replace(/^\[(?:WARN|ERROR|ERR|!!)\]\s*/iu, "") || text, level);
        });
    }

    function execute(payload) {
        return WhalgebraUI.requestJson(form.dataset.endpoint, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(payload)
        });
    }

    async function executeWithConfirmation(payload) {
        try {
            return await execute(payload);
        } catch (error) {
            if (!form.hasAttribute("data-confirm-overwrite") || payload.force
                || error.status !== 409 || error.code !== "OUTPUT_EXISTS") {
                throw error;
            }
            if (!window.confirm(`${error.message}\n\n是否整体替换该目录并继续？`)) {
                return null;
            }
            return execute({...payload, force: true});
        }
    }

    async function submitForm(event) {
        event.preventDefault();
        if (submitButton.disabled) {
            return;
        }
        const payload = createPayload();
        const inputs = form.querySelectorAll("input:enabled");
        inputs.forEach((input) => input.disabled = true);
        submitButton.disabled = true;
        submitButton.setAttribute("aria-busy", "true");
        WhalgebraUI.setStatus(status, "loading", "正在执行工具任务……");
        renderLogLines([], "正在执行工具任务……");

        try {
            const response = await executeWithConfirmation(payload);
            if (!response) {
                renderLogLines([], "已取消覆盖。");
                WhalgebraUI.setStatus(status, "ready", "已取消覆盖");
                return;
            }
            renderLogLines(response.logs, "执行完成。");
            const {totalFiles, successCount} = response.result;
            if (totalFiles === 0) {
                WhalgebraUI.setStatus(status, "warning", "输入目录中没有 SVG 文件");
            } else if (successCount < totalFiles) {
                WhalgebraUI.setStatus(status, "warning", `已处理 ${successCount}/${totalFiles} 个 SVG 文件，请检查日志`);
            } else {
                WhalgebraUI.setStatus(status, "success", "任务执行完成");
            }
        } catch (error) {
            if (error.code === "INPUT_CREATED") {
                renderLogLines([`[WARN] ${error.message}`, "放入 SVG 文件后请再次运行。"]);
                WhalgebraUI.setStatus(status, "warning", "输入目录已创建，等待添加 SVG 文件");
                return;
            }
            const uncertain = ["TIMEOUT", "NETWORK_ERROR", "INVALID_RESPONSE"].includes(error.code);
            const hint = uncertain ? "服务端任务可能仍在执行，请先核对输出目录再决定是否重试。" : "";
            renderLogLines([...(error.logs ?? []), `[ERROR] ${error.message} ${hint}`]);
            WhalgebraUI.setStatus(status, "error", uncertain ? "执行结果未确认，请检查日志" : "任务执行失败，请检查日志");
        } finally {
            inputs.forEach((input) => input.disabled = false);
            submitButton.disabled = false;
            submitButton.removeAttribute("aria-busy");
        }
    }

    async function checkServer() {
        retryButton.hidden = true;
        submitButton.disabled = true;
        WhalgebraUI.setStatus(status, "loading", "正在检查服务……");
        try {
            await WhalgebraUI.requestJson("/api/tools/status");
            WhalgebraUI.setStatus(status, "ready", "工具服务已连接");
            renderLogLines([], "等待执行。");
            submitButton.disabled = false;
        } catch (error) {
            WhalgebraUI.setStatus(status, "error", "工具服务不可用");
            renderLogLines([`[ERROR] ${error.message}`, "请在项目根目录运行 npm start，再从终端显示的本机地址打开工具页。"]);
            retryButton.hidden = false;
        }
    }

    form.addEventListener("submit", submitForm);
    retryButton.addEventListener("click", checkServer);
    checkServer();
});
