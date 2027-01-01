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
    const retryButton = document.querySelector('[data-action="retry"]');
    const autoScrollButton = document.querySelector('[data-action="auto-scroll"]');
    const runStatus = document.querySelector("[data-run-status]");
    const runStatusText = document.querySelector("[data-run-status-text]");
    const logger = WhalgebraUI.createLogConsole(output, {autoScrollButton, onProgress: showProgress});
    const testLogger = Object.freeze({
        log: (...args) => logger.queueLog("LOG", args),
        info: (...args) => logger.queueLog("INFO", args, "success"),
        warn: (...args) => logger.queueLog("WARN", args, "warn"),
        error: (...args) => logger.queueLog("ERR", args, "error")
    });
    const HISTORY_LIMIT = 4_000;
    const runButtons = [allButton];
    let lastRunStart;
    let isEngineConnected = false;
    let suitesReady = false;
    let activeRun = null;

    function showProgress(passed, failed) {
        if (activeRun && !activeRun.controller.signal.aborted) {
            runStatusText.textContent = `${passed} passed · ${failed} failed`;
        }
    }

    function waitForPaint(signal) {
        // 标签页移入后台后可能暂停绘制，取消操作仍须释放运行状态。
        return new Promise((resolve) => {
            const frame = window.requestAnimationFrame(() => {
                signal.removeEventListener("abort", cancel);
                resolve();
            });
            function cancel() {
                window.cancelAnimationFrame(frame);
                resolve();
            }
            signal.addEventListener("abort", cancel, {once: true});
        });
    }

    function startRunLog(title) {
        // 每次运行完整保留。只在下一轮开始时回收更早的记录，避免反复执行后长期持有大对象。
        if (lastRunStart?.parentNode === output && output.querySelectorAll(".log-row, .console-divider").length > HISTORY_LIMIT) {
            while (output.firstChild !== lastRunStart) {
                output.firstChild.remove();
            }
            logger.addLog("SYS", "Older logs cleared. The last run is still available.", "sys");
        }
        lastRunStart = logger.addDivider();
        logger.addLog("SYS", `Starting: ${title}`, "sys");
    }

    function syncControls() {
        const disabled = Boolean(activeRun) || !isEngineConnected || !suitesReady;
        runButtons.forEach((button) => {
            button.disabled = disabled;
        });
        document.body.classList.toggle("is-test-running", Boolean(activeRun));
        WhalgebraUI.setWorkspaceTarget(Boolean(activeRun));
        runStatus.hidden = !activeRun;
        cancelButton.hidden = !activeRun;
        cancelButton.disabled = !activeRun || activeRun.controller.signal.aborted;
        if (activeRun) {
            const action = activeRun.controller.signal.aborted ? "Cancelling" : "Running";
            runStatusText.textContent = `${action}: ${activeRun.title}`;
            WhalgebraUI.setStatus(status, "loading", runStatusText.textContent);
        }
    }

    function updateEngineStatus() {
        let isLoading = false;
        try {
            const engine = iframe.contentWindow;
            const frameDocument = iframe.contentDocument;
            isLoading = frameDocument && (frameDocument.URL === "about:blank" || frameDocument.readyState !== "complete");
            isEngineConnected = !isLoading && Boolean(engine?.MathPlus && engine.CalcConfig && engine.WorkerTools);
        } catch {
            isEngineConnected = false;
        }

        if (suitesReady && !activeRun) {
            if (isEngineConnected) {
                WhalgebraUI.setStatus(status, "ready", "Engine connected");
            } else if (isLoading) {
                WhalgebraUI.setStatus(status, "loading", "Waiting for the engine…");
            } else {
                WhalgebraUI.setStatus(status, "error", "Engine unavailable");
            }
        }
        syncControls();
        return isEngineConnected;
    }

    async function runTest(button) {
        if (activeRun || !suitesReady) {
            return;
        }

        if (!updateEngineStatus()) {
            logger.addLog("ERR", "Engine disconnected.", "error");
            return;
        }

        const mode = Number(button.dataset.testMode);
        const title = mode === 0 ? "All tests" : button.textContent.trim();
        const restoreFocus = document.activeElement === button;
        const controller = new AbortController();
        activeRun = {controller, title};
        try {
            syncControls();
            if (restoreFocus) cancelButton.focus();
            startRunLog(title);
            controller.signal.throwIfAborted();
            await waitForPaint(controller.signal);
            controller.signal.throwIfAborted();
            if (!updateEngineStatus()) {
                throw new Error("Engine disconnected.");
            }
            const result = await test(mode, iframe, {signal: controller.signal, logger: testLogger});
            logger.addLog("SYS", result ? "Tests passed." : "Tests failed. Check the log.", result ? "success" : "error");
        } catch (error) {
            if (error?.name === "AbortError") {
                logger.addLog("SYS", "Test cancelled.", "warn");
            } else {
                logger.addLog("FATAL", error.message, "error");
            }
        } finally {
            activeRun = null;
            updateEngineStatus();
            if (restoreFocus && !button.disabled && document.activeElement === document.body) {
                button.focus({preventScroll: true});
            }
        }
    }

    async function loadSuiteButtons() {
        if (suitesReady) return;
        const retrying = document.activeElement === retryButton;
        retryButton.hidden = true;
        WhalgebraUI.setStatus(status, "loading", "Loading test suites…");
        try {
            const suites = await loadWhalgebraTestSuites();
            for (const suite of suites) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "button button--secondary test-button";
                button.dataset.testMode = suite.id;
                button.appendChild(WhalgebraUI.createSpan(`${suite.id}. `, "suite-number"));
                button.appendChild(WhalgebraUI.createSpan(suite.title));
                button.title = suite.file ? `${suite.description} (${suite.file})` : suite.description;
                button.addEventListener("click", () => runTest(button));
                runButtons.push(button);
                suiteButtons.appendChild(button);
            }
            suitesReady = true;
            updateEngineStatus();
        } catch (error) {
            logger.addLog("ERR", error.message, "error");
            WhalgebraUI.setStatus(status, "error", "Could not load test suites.");
            retryButton.hidden = false;
        } finally {
            if (retrying && document.activeElement === document.body) {
                (suitesReady ? allButton : retryButton).focus();
            }
        }
    }

    allButton.addEventListener("click", () => runTest(allButton));
    clearButton.addEventListener("click", logger.clearLog);
    retryButton.addEventListener("click", loadSuiteButtons);
    cancelButton.addEventListener("click", () => {
        if (!activeRun || activeRun.controller.signal.aborted) {
            return;
        }
        activeRun.controller.abort();
        syncControls();
        logger.addLog("SYS", `Cancelling: ${activeRun.title}`, "warn");
    });
    iframe.addEventListener("load", () => {
        // iframe 重新导航后 WindowProxy 仍然存在，不能把旧用例继续派发给新核心。
        activeRun?.controller.abort();
        if (updateEngineStatus()) {
            logger.addLog("SYS", "MathPlus loaded.", "success");
        } else {
            logger.addLog("ERR", "The engine is unavailable. Reload the page to try again.", "error");
        }
    });

    updateEngineStatus();
    loadSuiteButtons();
});
