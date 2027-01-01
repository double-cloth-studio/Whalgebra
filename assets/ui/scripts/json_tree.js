(() => {
    "use strict";

    const {createSpan} = WhalgebraUI;
    const PAGE_SIZE = 200;

    function renderPrimitive(text, className, key) {
        const wrapper = document.createElement("div");
        wrapper.className = "json-tree";
        wrapper.appendChild(createSpan("", "jv-spacer"));
        if (key !== null) {
            wrapper.appendChild(createSpan(JSON.stringify(key), "jv-key"));
            wrapper.appendChild(createSpan(": ", "jv-punct"));
        }
        wrapper.appendChild(createSpan(text, className));
        return wrapper;
    }

    function createJsonTree(data, key = null, parent = null) {
        if (data === null || data === undefined) {
            return renderPrimitive(String(data), "jv-null", key);
        }
        if (typeof data === "boolean") {
            return renderPrimitive(String(data), "jv-boolean", key);
        }
        if (typeof data === "number") {
            return renderPrimitive(String(data), "jv-number", key);
        }
        if (typeof data === "string") {
            return renderPrimitive(JSON.stringify(data), "jv-string", key);
        }
        if (typeof data !== "object") {
            return renderPrimitive(String(data), "jv-string", key);
        }
        // 仅沿当前分支查找，兄弟节点可以共享对象，深层展开无需反复复制祖先数组。
        for (let node = parent; node; node = node.parent) {
            if (node.data === data) {
                return renderPrimitive("[Circular]", "jv-null", key);
            }
        }

        const isArray = Array.isArray(data);
        const keys = isArray ? null : Object.keys(data);
        const count = isArray ? data.length : keys.length;
        const container = document.createElement("div");
        const header = document.createElement(count ? "button" : "span");
        const openChar = isArray ? "[" : "{";
        const closeChar = isArray ? "]" : "}";
        container.className = "jv-node collapsed json-tree";
        header.className = "jv-header";

        if (count) {
            header.type = "button";
            header.setAttribute("aria-expanded", "false");
            header.setAttribute("aria-label", `${key ?? (isArray ? "Array" : "Object")} (${count} items)`);
            header.appendChild(createSpan("▼", "jv-toggle"));
        } else {
            header.appendChild(createSpan("", "jv-spacer"));
        }

        if (key !== null) {
            header.appendChild(createSpan(JSON.stringify(key), "jv-key"));
            header.appendChild(createSpan(": ", "jv-punct"));
        }
        header.appendChild(createSpan(openChar, "jv-punct"));
        if (count) {
            header.appendChild(createSpan(isArray ? `Array(${count})` : "...", "jv-ellipsis"));
        }
        container.appendChild(header);

        if (count) {
            const children = document.createElement("div");
            children.className = "jv-children";
            header.addEventListener("click", () => {
                if (!children.hasChildNodes()) {
                    renderFields(children, data, keys, parent);
                }
                const expanded = container.classList.toggle("expanded");
                container.classList.toggle("collapsed", !expanded);
                header.setAttribute("aria-expanded", String(expanded));
            });
            container.appendChild(children);
        }

        const footer = document.createElement("div");
        footer.className = "jv-footer";
        footer.appendChild(createSpan(closeChar, "jv-punct"));
        container.appendChild(footer);
        return container;
    }

    // 用例详情与嵌套节点共用分页、循环检测和键盘焦点处理。
    function renderFields(children, data, keys = Array.isArray(data) ? null : Object.keys(data), parent = null) {
        const count = keys ? keys.length : data.length;
        const branch = {data, parent, depth: (parent?.depth ?? 0) + 1};
        children.className = branch.depth > 8 ? "jv-children jv-compact" : "jv-children";

        function showPage(start) {
            const end = Math.min(start + PAGE_SIZE, count);
            let first;
            for (let i = start; i < end; i++) {
                const entryKey = keys ? keys[i] : null;
                const child = readChild(data, entryKey ?? i, entryKey, branch);
                children.appendChild(child);
                first ??= child;
            }
            if (end < count) {
                const more = document.createElement("button");
                more.type = "button";
                more.className = "jv-more";
                more.textContent = `Show ${Math.min(PAGE_SIZE, count - end)} more (${count - end} left)`;
                more.addEventListener("click", () => {
                    more.remove();
                    showPage(end);
                });
                children.appendChild(more);
            }
            if (start > 0) {
                const next = first.querySelector("button") ?? first;
                if (next === first) first.tabIndex = -1;
                next.focus();
            }
        }

        showPage(0);
    }

    function readChild(data, index, key, branch) {
        // 日志也可能包含带访问器的对象。保留出错字段和后续可读字段。
        let value;
        try {
            value = data[index];
        } catch (error) {
            return renderPrimitive(`[Read failed: ${error?.message ?? String(error)}]`, "jv-null", key);
        }
        return createJsonTree(value, key, branch);
    }

    window.WhalgebraUI.JsonTree = Object.freeze({create: createJsonTree, renderFields});
})();
