(() => {
    "use strict";

    const {createSpan} = WhalgebraUI;
    const GROUP_SIZE = 32;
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

    function casePrefix(args) {
        // 仅识别用例执行器的四个参数，文件名或标题中的 %c 仍是普通文本。
        if (!WhalgebraUI.JsonTree || !Array.isArray(args) || args.length !== 4
            || typeof args[0] !== "string" || typeof args[1] !== "string" || typeof args[2] !== "string"
            || args[3] === null || typeof args[3] !== "object") {
            return null;
        }
        return /^%c\[(Passed|Failed)\]%c /u.exec(args[0]);
    }

    function createLogConsole(output, {autoScrollButton = null, onProgress} = {}) {
        const autoScrollKey = "testConsole.autoScroll";
        let isAutoScroll = autoScrollButton ? WhalgebraUI.readSetting(autoScrollKey, true) : true;
        let framePending = false;
        const pending = [];
        let group = null;
        let passed = 0;
        let failed = 0;

        function flushRows() {
            if (!pending.length) return;
            if (!group) {
                group = document.createElement("div");
                group.className = "log-group";
            }
            group.append(...pending);
            pending.length = 0;
            if (!group.parentNode) output.appendChild(group);
            if (group.childElementCount === GROUP_SIZE) group = null;
            if (passed || failed) onProgress?.(passed, failed);
        }

        function scheduleUpdate() {
            if (framePending || (!pending.length && !isAutoScroll)) return;
            framePending = true;
            window.requestAnimationFrame(() => {
                framePending = false;
                flushRows();
                if (isAutoScroll) {
                    output.scrollTop = output.scrollHeight;
                }
            });
        }

        function appendCase(container, title, data) {
            const toggle = document.createElement("button");
            toggle.className = "log-details";
            toggle.type = "button";
            toggle.textContent = "Details";
            toggle.setAttribute("aria-label", `Details for ${title}`);
            toggle.setAttribute("aria-expanded", "false");
            let fields;
            toggle.addEventListener("click", () => {
                if (!fields) {
                    fields = document.createElement("div");
                    WhalgebraUI.JsonTree.renderFields(fields, data);
                    container.appendChild(fields);
                } else {
                    fields.hidden = !fields.hidden;
                }
                toggle.setAttribute("aria-expanded", String(!fields.hidden));
                if (!fields.hidden && fields.offsetHeight < output.clientHeight) {
                    fields.scrollIntoView({block: "nearest"});
                }
            });
            container.append(createSpan(title), toggle);
        }

        function appendConsoleArguments(container, values) {
            if (typeof values === "string") {
                container.appendChild(createSpan(values));
                return;
            }
            const args = Array.isArray(values) ? values : [values];
            for (let index = 0; index < args.length; index++) {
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

        function createRow(tag, args, level = "info") {
            const row = document.createElement("div");
            const meta = document.createElement("div");
            const content = document.createElement("div");
            const result = casePrefix(args);
            content.className = "log-content";
            if (result) {
                tag = result[1];
                if (tag === "Passed") {
                    level = "success";
                    passed++;
                } else {
                    level = "error";
                    failed++;
                }
                content.className += " log-case";
                appendCase(content, args[0].slice(result[0].length), args[3]);
            } else {
                appendConsoleArguments(content, args);
            }
            row.className = `log-row${level === "error" ? " log-row-error" : ""}`;
            meta.className = "log-meta";
            meta.appendChild(createSpan(getTimeString(), "log-time"));
            meta.appendChild(createSpan(`[${tag}]`, `log-tag ${tagClasses[level] || "tag-info"}`));
            row.append(meta, content);
            return row;
        }

        function queueLog(tag, args, level) {
            pending.push(createRow(tag, args, level));
            // 满组立即提交，后台暂停绘制时也不会积压整轮记录。
            if (pending.length + (group?.childElementCount ?? 0) === GROUP_SIZE) flushRows();
            scheduleUpdate();
        }

        function addLog(tag, args, level) {
            // 状态、取消与最终结果同步可见，不能越过未刷新的用例。
            flushRows();
            group = null;
            output.appendChild(createRow(tag, args, level));
            scheduleUpdate();
        }

        function addDivider() {
            flushRows();
            group = null;
            passed = 0;
            failed = 0;
            const divider = document.createElement("div");
            divider.className = "console-divider";
            output.appendChild(divider);
            return divider;
        }

        function clearLog() {
            pending.length = 0;
            group = null;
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
            scheduleUpdate();
        });

        return Object.freeze({
            addLog,
            queueLog,
            addDivider,
            clearLog
        });
    }

    window.WhalgebraUI.createLogConsole = createLogConsole;
})();
