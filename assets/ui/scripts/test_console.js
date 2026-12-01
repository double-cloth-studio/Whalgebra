import {loadWhalgebraTestSuites, test} from "../../../test/browser/test_logic.js";

WhalgebraUI.ready(() => {
    "use strict";

    const status = document.querySelector("[data-engine-status]");
    const output = document.getElementById("output");
    const iframe = document.getElementById("logicEngine");
    const allButton = document.querySelector('[data-test-mode="0"]');
    const suiteButtons = document.querySelector("[data-suite-buttons]");
    const clearButton = document.querySelector('[data-action="clear"]');
    const cancelButton = document.querySelector('[data-action="cancel"]');
    const autoScrollButton = document.querySelector('[data-action="auto-scroll"]');
    const runStatus = document.querySelector("[data-run-status]");
    const runStatusText = document.querySelector("[data-run-status-text]");
    const logger = WhalgebraUI.createLogConsole(output, {autoScrollButton});
    let isEngineConnected = false;
    let suitesReady = false;
    let activeRun = null;

    function waitForPaint() {
        return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
    }

    function createTestOutputLogger() {
        return Object.freeze({
            log: (...args) => logger.addLog("LOG", args),
            info: (...args) => logger.addLog("INFO", args, "success"),
            warn: (...args) => logger.addLog("WARN", args, "warn"),
            error: (...args) => logger.addLog("ERR", args, "error")
        });
    }

    function syncControls() {
        const disabled = Boolean(activeRun) || !isEngineConnected || !suitesReady;
        allButton.disabled = disabled;
        suiteButtons.querySelectorAll("button").forEach((button) => {
            button.disabled = disabled;
        });
        if (cancelButton) {
            cancelButton.hidden = !activeRun;
            cancelButton.disabled = !activeRun || Boolean(activeRun.cancelRequested);
        }
    }

    function setRunStatus(title) {
        document.body.classList.add("is-test-running");
        if (runStatus) {
            runStatus.hidden = false;
        }
        if (runStatusText) {
            runStatusText.textContent = `正在运行：${title}`;
        }
        WhalgebraUI.setStatus(status, "loading", `正在运行：${title}`);
        syncControls();
    }

    function clearRunStatus() {
        document.body.classList.remove("is-test-running");
        if (runStatus) {
            runStatus.hidden = true;
        }
        syncControls();
    }

    function updateEngineStatus() {
        let isLoading = false;
        try {
            isEngineConnected = Boolean(iframe.contentWindow?.MathPlus);
            const frameDocument = iframe.contentDocument;
            isLoading = frameDocument && (frameDocument.URL === "about:blank" || frameDocument.readyState !== "complete");
        } catch {
            isEngineConnected = false;
        }

        if (suitesReady && !activeRun) {
            if (isEngineConnected) {
                WhalgebraUI.setStatus(status, "ready", "计算核心已连接");
            } else if (isLoading) {
                WhalgebraUI.setStatus(status, "loading", "正在等待计算核心……");
            } else {
                WhalgebraUI.setStatus(status, "error", "计算核心连接失败");
            }
        }
        syncControls();
        return isEngineConnected;
    }

    async function runTest(mode, title) {
        if (activeRun || !suitesReady) {
            return;
        }

        if (!updateEngineStatus()) {
            logger.addLog("ERR", "计算核心连接已断开", "error");
            return;
        }

        const controller = new AbortController();
        activeRun = {controller, title, cancelRequested: false};
        setRunStatus(title);
        const divider = document.createElement("div");
        divider.className = "console-divider";
        output.appendChild(divider);
        logger.addLog("SYS", `开始运行：${title}`, "sys");
        try {
            await waitForPaint();
            if (!isEngineConnected) {
                throw new Error("计算核心连接已断开");
            }
            const result = await test(mode, iframe, {signal: controller.signal, logger: createTestOutputLogger()});
            logger.addLog("SYS", result ? "测试通过" : "测试未通过，存在错误", result ? "success" : "error");
        } catch (error) {
            if (error?.name === "AbortError") {
                logger.addLog("SYS", "测试已取消", "warn");
            } else {
                logger.addLog("FATAL", error.message, "error");
            }
        } finally {
            activeRun = null;
            clearRunStatus();
            updateEngineStatus();
        }
    }

    async function loadSuiteButtons() {
        try {
            const suites = await loadWhalgebraTestSuites({logger: createTestOutputLogger()});
            for (const suite of suites) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "button button--secondary test-button";
                button.dataset.testMode = suite.id;
                button.textContent = `${suite.id}. ${suite.title}`;
                button.title = suite.file ? `${suite.description}（${suite.file}）` : suite.description;
                button.addEventListener("click", () => runTest(suite.id, button.textContent));
                suiteButtons.appendChild(button);
            }
            suitesReady = true;
            updateEngineStatus();
        } catch (error) {
            logger.addLog("ERR", error.message, "error");
            WhalgebraUI.setStatus(status, "error", "测试清单加载失败，请刷新重试");
        }
    }

    allButton.addEventListener("click", () => runTest(0, "全部测试集"));
    clearButton.addEventListener("click", logger.clearLog);
    cancelButton?.addEventListener("click", () => {
        if (!activeRun || activeRun.cancelRequested) {
            return;
        }
        activeRun.cancelRequested = true;
        activeRun.controller.abort();
        cancelButton.disabled = true;
        if (runStatusText) {
            runStatusText.textContent = `正在取消：${activeRun.title}`;
        }
        WhalgebraUI.setStatus(status, "loading", `正在取消：${activeRun.title}`);
        logger.addLog("SYS", `正在取消：${activeRun.title}`, "warn");
    });
    iframe.addEventListener("load", () => {
        if (updateEngineStatus()) {
            logger.addLog("SYS", "计算核心 MathPlus 已加载。", "success");
        } else {
            logger.addLog("ERR", "页面已加载，但未找到 MathPlus 对象。", "error");
        }
    });

    updateEngineStatus();
    loadSuiteButtons();
});
