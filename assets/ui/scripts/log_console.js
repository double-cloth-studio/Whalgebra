(() => {
    "use strict";

    const {createSpan} = WhalgebraUI;
    const tagClasses = {
        error: "tag-error",
        warn: "tag-warn",
        success: "tag-success",
        sys: "tag-sys",
        info: "tag-info"
    };

    function getTimeString() {
        const now = new Date();
        const hours = String(now.getHours()).padStart(2, "0");
        const minutes = String(now.getMinutes()).padStart(2, "0");
        const seconds = String(now.getSeconds()).padStart(2, "0");
        return `${hours}:${minutes}:${seconds}.${String(now.getMilliseconds()).padStart(3, "0")}`;
    }

    function createLogConsole(output, {autoScrollButton = null} = {}) {
        const autoScrollKey = "testConsole.autoScroll";
        let isAutoScroll = autoScrollButton ? WhalgebraUI.readSetting(autoScrollKey, true) : true;
        let scrollPending = false;

        function scheduleScroll() {
            if (!isAutoScroll || scrollPending) {
                return;
            }
            // 大批量工具日志只在下一帧读取一次布局，关闭自动滚动也会阻止已安排的跳转。
            scrollPending = true;
            window.requestAnimationFrame(() => {
                scrollPending = false;
                if (isAutoScroll) {
                    output.scrollTop = output.scrollHeight;
                }
            });
        }

        function appendConsoleArguments(container, values) {
            if (typeof values === "string") {
                container.appendChild(createSpan(values));
                return;
            }
            const args = Array.isArray(values) ? values : [values];
            let startIndex = 0;

            // 仅识别测试执行器的结果前缀，文件名或用例标题中的 %c 是普通文本。
            const prefix = typeof args[0] === "string" && args[0].match(/^%c\[(Passed|Failed)\]%c/u);
            if (prefix && typeof args[1] === "string" && typeof args[2] === "string") {
                container.appendChild(createSpan(`[${prefix[1]}]`, prefix[1] === "Passed" ? "tag-success" : "tag-error"));
                container.appendChild(createSpan(args[0].slice(prefix[0].length)));
                startIndex = 3;
            }

            for (let index = startIndex; index < args.length; index++) {
                const value = args[index];
                if (index > 0) {
                    container.appendChild(document.createTextNode(" "));
                }
                if (typeof value === "object" && value !== null && WhalgebraUI.JsonTree) {
                    container.appendChild(WhalgebraUI.JsonTree.create(value));
                } else {
                    container.appendChild(createSpan(String(value)));
                }
            }
        }

        function addLog(tag, args, level = "info") {
            const row = document.createElement("div");
            const meta = document.createElement("div");
            const content = document.createElement("div");
            const fullTime = getTimeString();
            row.className = `log-row${level === "error" ? " log-row-error" : ""}`;
            meta.className = "log-meta";
            meta.appendChild(createSpan(fullTime, "log-time log-time-full"));
            meta.appendChild(createSpan(fullTime.slice(3), "log-time log-time-short"));
            meta.appendChild(createSpan(`[${tag}]`, `log-tag ${tagClasses[level] || "tag-info"}`));
            content.className = "log-content";
            appendConsoleArguments(content, args);
            row.append(meta, content);
            output.appendChild(row);

            scheduleScroll();
        }

        function addDivider() {
            const divider = document.createElement("div");
            divider.className = "console-divider";
            output.appendChild(divider);
            return divider;
        }

        function clearLog() {
            output.replaceChildren();
            addLog("SYS", "Console cleared.", "sys");
        }

        function syncAutoScrollButton() {
            if (autoScrollButton) {
                autoScrollButton.setAttribute("aria-pressed", String(isAutoScroll));
                autoScrollButton.textContent = `Auto-scroll: ${isAutoScroll ? "On" : "Off"}`;
            }
        }

        syncAutoScrollButton();
        autoScrollButton?.addEventListener("click", () => {
            isAutoScroll = !isAutoScroll;
            WhalgebraUI.saveSetting(autoScrollKey, isAutoScroll);
            syncAutoScrollButton();
            scheduleScroll();
        });

        return Object.freeze({
            addLog,
            addDivider,
            clearLog
        });
    }

    window.WhalgebraUI.createLogConsole = createLogConsole;
})();
