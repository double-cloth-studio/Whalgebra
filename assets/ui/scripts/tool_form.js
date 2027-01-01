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
        if (/^\[WARN\]/iu.test(line)) {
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
        if (lines.length === 0) {
            logger.addLog("SYS", fallback, "sys");
            return;
        }

        lines.forEach((line) => {
            const text = line.trim();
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
            if (!window.confirm(`${error.message}\n\nReplace the entire directory and continue?`)) {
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
        const previousFocus = document.activeElement;
        inputs.forEach((input) => input.disabled = true);
        submitButton.disabled = true;
        submitButton.setAttribute("aria-busy", "true");
        WhalgebraUI.setWorkspaceTarget(true);
        WhalgebraUI.setStatus(status, "loading", "Running task…");
        renderLogLines([], "Running task…");

        try {
            const response = await executeWithConfirmation(payload);
            if (!response) {
                renderLogLines([], "Overwrite cancelled.");
                WhalgebraUI.setStatus(status, "ready", "Overwrite cancelled");
                return;
            }
            renderLogLines(response.logs, "Task complete.");
            const {totalFiles, successCount} = response.result;
            if (totalFiles === 0) {
                WhalgebraUI.setStatus(status, "warning", "No SVG files found");
            } else if (successCount < totalFiles) {
                WhalgebraUI.setStatus(status, "warning", `Processed ${successCount}/${totalFiles} files. Check the log.`);
            } else {
                WhalgebraUI.setStatus(status, "success", "Task complete");
            }
        } catch (error) {
            if (error.code === "INPUT_CREATED") {
                renderLogLines([`[WARN] ${error.message}`, "Add SVG files and run the task again."]);
                WhalgebraUI.setStatus(status, "warning", "Input directory created. Add SVG files.");
                return;
            }
            const uncertain = ["TIMEOUT", "NETWORK_ERROR", "INVALID_RESPONSE"].includes(error.code);
            const hint = uncertain ? "The task may still be running. Check the output directory before retrying." : "";
            renderLogLines([...(error.logs ?? []), `[ERROR] ${error.message} ${hint}`]);
            WhalgebraUI.setStatus(status, "error", uncertain ? "Result unconfirmed. Check the log." : "Task failed. Check the log.");
        } finally {
            inputs.forEach((input) => input.disabled = false);
            submitButton.disabled = false;
            submitButton.removeAttribute("aria-busy");
            WhalgebraUI.setWorkspaceTarget(false);
            if (previousFocus && document.activeElement === document.body && form.contains(previousFocus)) {
                previousFocus.focus({preventScroll: true});
            }
        }
    }

    async function checkServer() {
        const retrying = document.activeElement === retryButton;
        retryButton.hidden = true;
        submitButton.disabled = true;
        WhalgebraUI.setStatus(status, "loading", "Checking service…");
        try {
            await WhalgebraUI.requestJson("/api/tools/status");
            WhalgebraUI.setStatus(status, "ready", "Tools connected");
            renderLogLines([], "Ready.");
            submitButton.disabled = false;
        } catch (error) {
            WhalgebraUI.setStatus(status, "error", "Tools unavailable");
            renderLogLines([`[ERROR] ${error.message}`, "Run npm start in the project root and reopen this page at the local address shown in the terminal."]);
            retryButton.hidden = false;
        } finally {
            if (retrying && document.activeElement === document.body) {
                (submitButton.disabled ? retryButton : submitButton).focus();
            }
        }
    }

    form.addEventListener("submit", submitForm);
    retryButton.addEventListener("click", checkServer);
    checkServer();
});
