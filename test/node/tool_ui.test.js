import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {setImmediate} from "node:timers/promises";
import vm from "node:vm";

const readScript = (name) => readFile(new URL(`../../assets/ui/scripts/${name}.js`, import.meta.url), "utf8");
const [sharedScript, toolScript, logScript] = await Promise.all(["shared", "tool_form", "log_console"].map(readScript));
const portalScript = await readScript("portal");

function createPage(globals) {
    const page = vm.createContext({
        AbortSignal,
        document: {
            readyState: "loading", addEventListener() {
            }
        },
        ...globals
    });
    page.window = page;
    vm.runInContext(sharedScript, page);
    return page;
}

function readApiResponse(response, options) {
    const page = createPage({fetch: async () => response});
    return page.WhalgebraUI.requestJson("/api/tools/status", options);
}

test("工具页面仅将明确的 API 成功响应视为已连接", async () => {
    assert.deepEqual(await readApiResponse(Response.json({ok: true})), {ok: true});
    for (const body of ["<html></html>", "null", "{}", '{"ok":"true"}']) {
        await assert.rejects(readApiResponse(new Response(body)), /Invalid response from the tools API/u);
    }
});

test("工具页面保留覆盖冲突的错误码及日志，普通 HTTP 错误显示状态码", async () => {
    const body = {ok: false, error: "目录已存在", code: "OUTPUT_EXISTS", logs: ["读取完成"]};
    await assert.rejects(readApiResponse(Response.json(body, {status: 409})), {
        message: body.error,
        code: body.code,
        logs: body.logs
    });
    await assert.rejects(readApiResponse(new Response(null, {status: 503})), /HTTP 503/u);
});

test("工具执行必须收到结果对象和日志，不能把探活响应当作执行成功", async () => {
    const options = {method: "POST"};
    for (const body of [{ok: true}, {ok: true, result: {}, logs: null}, {ok: true, result: [], logs: []}]) {
        await assert.rejects(readApiResponse(Response.json(body), options), /Invalid response from the tools API/u);
    }
    const body = {ok: true, result: {totalFiles: 0, successCount: 0}, logs: []};
    assert.deepEqual(await readApiResponse(Response.json(body), options), body);
});

test("请求和响应体读取均受超时约束，主动中止保留原始原因", async () => {
    const timeouts = [];
    const page = createPage({
        AbortSignal: {
            timeout(ms) {
                timeouts.push(ms);
                return AbortSignal.abort(new DOMException("超时", "TimeoutError"));
            }
        },
        fetch: async (_, {signal, method}) => {
            if (method === "POST") {
                return {json: async () => signal.throwIfAborted()};
            }
            signal.throwIfAborted();
        }
    });
    const {requestJson} = page.WhalgebraUI;
    await assert.rejects(requestJson("/api/tools/status"), {code: "TIMEOUT"});
    await assert.rejects(requestJson("/api/tools/reverse-build", {method: "POST"}), {code: "TIMEOUT"});
    assert.deepEqual(timeouts, [5_000, 120_000]);
    const reason = new Error("主动取消");
    await assert.rejects(requestJson("/api/tools/status", {signal: AbortSignal.abort(reason)}), (error) => error === reason);
});

function createPortal({protocol = "http:", hash = "", fetch}) {
    const link = () => ({
        enabled: true,
        removeAttribute(name) {
            if (name === "href") this.enabled = false;
            delete this[name];
        },
        setAttribute(name, value) {
            this[name] = value;
        }
    });
    const status = {dataset: {panel: "development"}, querySelector: () => null};
    const consoleLink = link();
    const toolLink = link();
    const brand = {href: "web"};
    const switcher = {hidden: true};
    const panels = [status, {dataset: {panel: "release"}}];
    const modes = ["#development", "#release"].map((hash) => ({...link(), hash}));
    const platforms = ["windows", "android"];
    const downloads = platforms.map((download) => ({...link(), dataset: {download}, "aria-disabled": "true"}));
    const versions = ["standalone", "web", ...platforms].map((version) => ({
        dataset: {version}, textContent: platforms.includes(version) ? "Unavailable · " : ""
    }));
    const selectors = {
        ".portal-modes a": modes, "[data-panel]": panels, "[data-version]": versions, "[data-download]": downloads,
        "[data-server-only=tool]": [toolLink], "[data-server-only]": [consoleLink, toolLink]
    };
    const document = {
        readyState: "complete",
        body: {classList: {add() {}}},
        querySelector(selector) {
            if (selector === ".portal-brand") return brand;
            if (selector === ".portal-modes") return switcher;
            if (selector === "[data-service-status]") return status;
            return {href: selector.includes("release") ? "web" : "standalone"};
        },
        querySelectorAll: (selector) => selectors[selector]
    };
    const page = createPage({document, location: {protocol, hash}, fetch, addEventListener(event, callback) {
        this[event] = callback;
    }});
    vm.runInContext(portalScript, page);
    return {page, status, consoleLink, toolLink, panels, modes, brand, switcher, downloads, versions};
}

test("文件模式禁用全部服务入口，局域网预览仍允许进入测试控制台", async () => {
    for (const isFile of [true, false]) {
        const {status, consoleLink, toolLink} = createPortal({
            protocol: isFile ? "file:" : "http:",
            fetch: async (url) => url === "/api/releases" ? Response.json({ok: true, development: true})
                : Response.json({ok: false, code: "TOOLS_DISABLED_IN_LAN"}, {status: 403})
        });
        await setImmediate();
        assert.equal(status.dataset.state, "warning");
        assert.equal(consoleLink.enabled, !isFile);
        assert.equal(toolLink.enabled, false);
    }
});

test("Release mode reads each version independently and checks tools only on entry to development", async () => {
    const requests = [];
    const {page, panels, modes, brand, downloads, versions} = createPortal({
        hash: "#release",
        fetch: async (url) => {
            requests.push(url);
            return Response.json({ok: true, development: true, standalone: null, web: "v5.2.1", installers: {
                windows: {name: "whalgebra-v4.0.0-win-x64.exe", version: "v4.0.0"},
                android: {name: "whalgebra.apk", version: null}
            }});
        }
    });
    await setImmediate();
    assert.deepEqual(requests, ["/api/releases"]);
    assert.deepEqual(panels.map(panel => panel.hidden), [true, false]);
    assert.equal(modes[1]["aria-current"], "page");
    assert.equal(brand.href, "web");
    assert.deepEqual(versions.map(label => label.textContent), ["", "v5.2.1 · ", "v4.0.0 · ", ""]);
    assert.equal(downloads[0].href, "./dist/whalgebra-v4.0.0-win-x64.exe");
    assert.equal(downloads[0].download, "whalgebra-v4.0.0-win-x64.exe");
    assert.equal(downloads[1].href, "./dist/whalgebra.apk");
    assert.equal(downloads[1].download, "whalgebra.apk");
    assert.ok(downloads.every(link => !link["aria-disabled"]));
    for (const hash of ["#development", "#release", "#unknown"]) {
        page.location.hash = hash;
        page.hashchange();
    }
    assert.deepEqual(panels.map(panel => panel.hidden), [false, true]);
    assert.equal(modes[0]["aria-current"], "page");
    assert.equal(brand.href, "standalone");
    assert.deepEqual(requests, ["/api/releases", "/api/tools/status"]);
});

test("Release-only mode ignores development fragments without contacting the tools API", async () => {
    const requests = [];
    const {page, switcher, brand, versions, downloads} = createPortal({
        hash: "#development",
        fetch: async (url) => {
            requests.push(url);
            return Response.json({ok: true, development: false, web: "v2.1.0", installers: {
                android: {name: "whalgebra-v2.0.1.apk", version: "v2.0.1"}
            }});
        }
    });
    await setImmediate();
    assert.deepEqual(requests, ["/api/releases"]);
    assert.equal(switcher.hidden, true);
    assert.equal(page.hashchange, undefined);
    assert.equal(brand.href, "web");
    assert.equal(versions[1].textContent, "v2.1.0 · ");
    assert.equal(versions[2].textContent, "Unavailable · ");
    assert.equal(downloads[0]["aria-disabled"], "true");
    assert.equal(downloads[0].href, undefined);
    assert.equal(versions[3].textContent, "v2.0.1 · ");
    assert.equal(downloads[1].href, "./dist/whalgebra-v2.0.1.apk");
    assert.equal(downloads[1].download, "whalgebra-v2.0.1.apk");
    assert.equal(downloads[1]["aria-disabled"], undefined);
});

test("Unavailable release data keeps the web app and disables downloads without redirects", async () => {
    for (const protocol of ["file:", "http:"]) {
        const {versions, downloads, brand} = createPortal({
            protocol, hash: "#release", fetch: async () => new Response("unavailable", {status: 404})
        });
        await setImmediate();
        assert.deepEqual(versions.map(label => label.textContent), ["", "", "Unavailable · ", "Unavailable · "]);
        assert.ok(downloads.every(link => link["aria-disabled"] === "true" && !link.href && !link.download));
        assert.equal(brand.href, "web");
    }
});

test("Malformed installer metadata cannot enable downloads or hide the unavailable label", async () => {
    for (const name of [null, {}, "../other.apk", "whalgebra.apk", "", "whalgebra-debug-win-x64.exe",
        "whalgebra-v2.0-win-x64.exe", "whalgebra.exe-win-x64.exe"]) {
        const {versions, downloads} = createPortal({
            fetch: async () => Response.json({ok: true, installers: {
                windows: {name, version: "v2.0.0"}, android: {name: "whalgebra.apk", version: null}
            }})
        });
        await setImmediate();
        assert.equal(downloads[0].href, undefined);
        assert.equal(versions[2].textContent, "Unavailable · ");
        assert.equal(downloads[1].href, "./dist/whalgebra.apk");
    }
});

test("An unconfirmed version leaves the platform label blank without blocking a valid filename", async () => {
    const {downloads, versions} = createPortal({
        fetch: async () => Response.json({ok: true, standalone: "unknown", web: "v2.0.0-preview", installers: {
            windows: {name: "whalgebra-v2.1.0-win-x64.exe", version: "v2.0.0"},
            android: {name: "whalgebra.apk", version: "v2.0.0"}
        }})
    });
    await setImmediate();
    assert.deepEqual(downloads.map(link => link.href), ["./dist/whalgebra-v2.1.0-win-x64.exe", "./dist/whalgebra.apk"]);
    assert.deepEqual(versions.map(label => label.textContent), ["", "", "", ""]);
});

test("A failed status probe can recover on return to development without duplicate requests", async () => {
    let probes = 0;
    const {page, status} = createPortal({fetch: async (url) => {
        if (url === "/api/releases") return Response.json({ok: true, development: true});
        if (++probes === 1) throw new TypeError("Disconnected");
        return Response.json({ok: true});
    }});
    await setImmediate();
    assert.equal(status.dataset.state, "warning");
    for (const hash of ["#release", "#development", "#release", "#development"]) {
        page.location.hash = hash;
        page.hashchange();
    }
    await setImmediate();
    assert.equal(probes, 2);
    assert.equal(status.dataset.state, "ready");
});

function createStorage() {
    const data = new Map();
    return {
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, String(value))
    };
}

function createToolPage(fetch, confirm, {localStorage, svg = false, force = false} = {}) {
    const body = {};
    let activeElement = body;
    const submitButton = {
        get disabled() {
            return this.locked;
        },
        set disabled(locked) {
            this.locked = locked;
            if (locked && activeElement === this) activeElement = body;
        },
        focus() {
            activeElement = this;
            this.focused = true;
        },
        setAttribute() {
        }, removeAttribute() {
        }
    };
    const retryButton = {
        addEventListener(_, fn) {
            this.click = fn;
        }
    };
    const status = {dataset: {}, querySelector: () => null};
    const records = [];
    const log = {
        replaceChildren() {
            records.length = 0;
        }
    };
    const fields = svg ? {inputDir: "tmp/input", outputDir: "tmp/output-css", tempDir: "tmp/output-svg"}
                       : {outputDir: "tmp/example", force};
    const inputs = Object.entries(fields).map(([name, value]) => ({
        name, disabled: false,
        ...(typeof value === "boolean" ? {type: "checkbox", checked: value} : {type: "text", value}),
        addEventListener(event, fn) {
            this[event] = fn;
        }
    }));
    const form = {
        dataset: {endpoint: svg ? "/api/tools/svg-compressor" : "/api/tools/reverse-build"},
        hasAttribute: (name) => !svg && name === "data-confirm-overwrite",
        contains: (node) => node === submitButton || inputs.includes(node),
        querySelector: (name) => name.includes("submit") ? submitButton : retryButton,
        querySelectorAll: (name) => name.includes("checkbox") ? inputs.filter(item => item.type === "checkbox") : inputs,
        addEventListener(_, fn) {
            this.submit = () => {
                if (!submitButton.disabled) activeElement = submitButton;
                return fn({preventDefault() {}});
            };
        }
    };
    const page = createPage({
        fetch, confirm, localStorage, FormData: class {
            entries() {
                return inputs.filter(item => item.type === "text").map(item => [item.name, item.value]);
            }
        }
    });
    const workspace = {};
    const nodes = {"[data-tool-form]": form, "[data-tool-log]": log, "[data-tool-status]": status,
        "[data-workspace]": workspace};
    page.document = {querySelector: (name) => nodes[name], body, get activeElement() {
        return activeElement;
    }};
    page.WhalgebraUI.createLogConsole = () => ({addLog: (tag, text, level) => records.push({tag, text, level})});
    vm.runInContext(toolScript, page);
    return {form, status, submitButton, retryButton, input: inputs[0], inputs, records, workspace};
}

const conflict = (code) => Response.json({ok: false, code, error: "目录冲突"}, {status: 409});

test("Workspace only opens a new tab while a tool request is in progress", async () => {
    for (const svg of [true, false]) {
        const {form, workspace} = createToolPage(async (_, {body}) =>
            body ? conflict("OUTPUT_BUSY") : Response.json({ok: true}), null, {svg});
        await setImmediate();
        assert.notEqual(workspace.target, "_blank");
        const pending = form.submit();
        assert.equal(workspace.target, "_blank");
        assert.match(workspace.ariaLabel, /new tab/u);
        await pending;
        assert.equal(workspace.target, "_self");
        assert.equal(workspace.textContent, "Workspace");
    }
});

test("Invalid tool summaries never report success, repeat writes or lose the submit focus", async () => {
    for (const [svg, result, logs] of [[false, {}, []], [true, {totalFiles: 1, successCount: 2}, []],
        [true, {totalFiles: 1, successCount: 1}, [{}]], [false, {jsCount: 1, cssCount: -1}, []]]) {
        let posts = 0;
        const {form, status, submitButton, records} = createToolPage(async (_, {body}) => {
            if (!body) return Response.json({ok: true});
            posts++;
            return Response.json({ok: true, result, logs});
        }, () => assert.fail("Unexpected confirmation"), {svg});
        await setImmediate();
        await form.submit();
        assert.equal(posts, 1);
        assert.equal(status.dataset.state, "error");
        assert.equal(submitButton.disabled, false);
        assert.equal(submitButton.focused, true);
        assert.match(records.at(-1).text, /check the output/i);
    }
});

test("Tool pages restore edits separately and keep one-time overwrite confirmation temporary", async () => {
    const html = await readFile(new URL("../../tools/web/reverse_build.html", import.meta.url), "utf8");
    const forceField = html.match(/<input\b[^>]*\bname="force"[^>]*>/u)?.[0];
    assert.match(forceField, /\bchecked\b/u);
    const localStorage = createStorage();
    const requests = [];
    const open = (svg = false) => createToolPage(async (_, {body}) => {
        if (!body) {
            return Response.json({ok: true});
        }
        requests.push(JSON.parse(body));
        return conflict("OUTPUT_EXISTS");
    }, () => true, {localStorage, svg, force: true});
    const [output, force] = open().inputs;
    assert.equal(force.checked, true);
    force.checked = false;
    force.change();
    output.value = "tmp/preview";
    output.input();
    const svg = open(true).inputs;
    assert.equal(svg[1].value, "tmp/output-css");
    const paths = ["tmp/icons", "tmp/css", ""];
    svg.forEach((field, index) => {
        field.value = paths[index];
        field.input();
    });
    assert.deepEqual(open(true).inputs.map(field => field.value), paths);
    const restored = open();
    await setImmediate();
    assert.equal(requests.length, 0);
    await restored.form.submit();
    assert.deepEqual(requests, [{outputDir: "tmp/preview", force: false}, {outputDir: "tmp/preview", force: true}]);
    assert.equal(open().inputs[1].checked, false);
});

test("Invalid or unavailable storage leaves settings usable", () => {
    for (const raw of ["{", '"false"', "null"]) {
        const {readSetting} = createPage({localStorage: {getItem: () => raw}}).WhalgebraUI;
        assert.equal(readSetting("flag", true), true);
    }
    const blocked = () => {
        throw new Error("Storage disabled");
    };
    const {readSetting, saveSetting} = createPage({localStorage: {getItem: blocked, setItem: blocked}}).WhalgebraUI;
    assert.equal(readSetting("path", "tmp/input"), "tmp/input");
    assert.doesNotThrow(() => saveSetting("path", "tmp/new"));
});

test("探活失败后允许重新连接，执行中锁定快照并拒绝重复提交，繁忙冲突不会触发覆盖", async () => {
    let requests = 0;
    let prompts = 0;
    const {form, status, retryButton, submitButton, input} = createToolPage(async () => {
        requests += 1;
        if (requests === 1) {
            throw new TypeError("连接中断");
        }
        return requests === 2 ? Response.json({ok: true}) : conflict("OUTPUT_BUSY");
    }, () => ++prompts);
    await setImmediate();
    assert.equal(status.dataset.state, "error");
    assert.equal(submitButton.disabled, true);
    assert.equal(retryButton.hidden, false);
    await retryButton.click();
    assert.equal(status.dataset.state, "ready");
    assert.equal(retryButton.hidden, true);
    const pending = form.submit();
    assert.equal(input.disabled, true);
    assert.equal(submitButton.disabled, true);
    await Promise.all([pending, form.submit()]);
    assert.equal(requests, 3);
    assert.equal(prompts, 0);
    assert.equal(input.disabled, false);
    assert.equal(submitButton.disabled, false);
    assert.equal(status.dataset.state, "error");
});

test("只有明确确认覆盖时才会再次提交相同目标，并且至多重试一次", async () => {
    for (const accept of [false, true]) {
        const requests = [];
        let prompts = 0;
        const {form, status} = createToolPage(async (_, {body}) => {
            if (!body) {
                return Response.json({ok: true});
            }
            requests.push(JSON.parse(body));
            return conflict("OUTPUT_EXISTS");
        }, () => {
            prompts += 1;
            return accept;
        });
        await setImmediate();
        await form.submit();
        assert.equal(prompts, 1);
        const payload = {outputDir: "tmp/example", force: false};
        assert.deepEqual(requests, accept ? [payload, {...payload, force: true}] : [payload]);
        assert.equal(status.dataset.state, accept ? "error" : "ready");
    }
});

test("网络中断时提示核对产物，用户手动重试后日志级别不受文件名影响", async () => {
    let attempts = 0;
    const {form, status, records} = createToolPage(async (_, {body}) => {
        if (!body) {
            return Response.json({ok: true});
        }
        if (++attempts === 1) {
            throw new TypeError("连接中断");
        }
        return Response.json({
            ok: true, result: {cssCount: 0, jsCount: 0},
            logs: ["Processing: failed.html", "Output to: tmp/[WARN]", "Success! Process completed."]
        });
    });
    await setImmediate();
    await form.submit();
    assert.equal(status.dataset.state, "error");
    assert.equal(attempts, 1);
    assert.match(records[0].text, /Check the output directory before retrying/u);
    await form.submit();
    assert.equal(status.dataset.state, "success");
    assert.deepEqual(records.map(({level}) => level), ["info", "info", "success"]);
    assert.equal(records[1].text, "Output to: tmp/[WARN]");
});

test("Cancelling before the first frame releases the console controls and restores focus", async (t) => {
    const body = {classList: {toggle() {}}};
    const elements = new Map();
    function element(selector) {
        if (!elements.has(selector)) {
            elements.set(selector, {
                dataset: {}, appendChild() {},
                addEventListener(name, listener) { this[name] = listener; },
                focus() { document.activeElement = this; },
                set disabled(value) {
                    this.locked = value;
                    if (value && document.activeElement === this) document.activeElement = body;
                },
                get disabled() { return this.locked; }
            });
        }
        return elements.get(selector);
    }
    const document = {body, querySelector: element, getElementById: element, createElement: () => element("suite")};
    const all = element('[data-test-mode="0"]');
    const cancel = element('[data-action="cancel"]');
    all.textContent = "Run all tests";
    all.dataset.testMode = "0";
    element("logicEngine").contentWindow = {MathPlus: {}, CalcConfig: {}, WorkerTools: {}};
    const frames = new Set();
    const window = {
        requestAnimationFrame(fn) { frames.add(fn); return fn; },
        cancelAnimationFrame(fn) { frames.delete(fn); }
    };
    vm.runInNewContext(sharedScript, {window, document});
    const WhalgebraUI = {
        ...window.WhalgebraUI,
        ready: (fn) => fn(), setStatus() {},
        createLogConsole: () => ({addLog() {}, addDivider() {}})
    };
    // 在独立的 Node 测试进程中加载真实控制台入口，不派发任何动画帧。
    for (const [key, value] of Object.entries({document, window, WhalgebraUI, WhalgebraTestSuites: undefined})) {
        const original = Object.getOwnPropertyDescriptor(globalThis, key);
        t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
        globalThis[key] = value;
    }
    t.mock.method(globalThis, "fetch", async () => Response.json([
        {id: 3, title: "Errors", file: "errors.json", includeInAll: true}
    ]));
    await import("../../assets/ui/scripts/test_console.js");
    await setImmediate();
    assert.equal(all.disabled, false);
    all.focus();
    const pending = all.click();
    assert.equal(document.activeElement, cancel);
    assert.equal(element("[data-workspace]").target, "_blank");
    assert.equal(frames.size, 1);
    cancel.click();
    assert.equal(frames.size, 0);
    await pending;
    assert.equal(all.disabled, false);
    assert.equal(cancel.hidden, true);
    assert.equal(element("[data-workspace]").target, "_self");
    assert.equal(document.activeElement, all);
});

test("Auto-scroll persists across console instances and does not affect tool logs", () => {
    const localStorage = createStorage();
    const frames = [];
    const open = (withButton = true) => {
        const page = createPage({localStorage, requestAnimationFrame: fn => frames.push(fn)});
        page.document.createElement = () => ({
            childNodes: [], append() {
            }, appendChild() {
            }
        });
        vm.runInContext(logScript, page);
        const button = {
            addEventListener(_, fn) {
                this.click = fn;
            },
            setAttribute(name, value) {
                this[name] = value;
            }
        };
        const logger = page.WhalgebraUI.createLogConsole(page.document.createElement(), {
            autoScrollButton: withButton ? button : null
        });
        logger.addLog("INFO", "Ready");
        return button;
    };
    const button = open();
    assert.equal(button["aria-pressed"], "true");
    button.click();
    frames.length = 0;
    const restored = open();
    assert.equal(restored["aria-pressed"], "false");
    assert.equal(restored.textContent, button.textContent);
    assert.equal(frames.length, 0);
    open(false);
    assert.equal(frames.length, 1);
    restored.click();
    assert.equal(open()["aria-pressed"], "true");
});

function createTreePage(script) {
    const page = createPage({});
    page.document.createElement = (tag) => ({
        tag, childNodes: [], classList: {toggle() { return true; }},
        setAttribute(name, value) { this[name] = value; },
        hasChildNodes() { return this.childNodes.length > 0; },
        get childElementCount() { return this.childNodes.length; },
        append(...nodes) { for (const node of nodes) this.appendChild(node); },
        replaceChildren() { this.childNodes.length = 0; },
        appendChild(node) { this.childNodes.push(node); node.parentNode = this; },
        remove() { this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); },
        addEventListener(type, handler) { this[type] = handler; },
        querySelector(selector) { return this.childNodes.find((node) => node.tag === selector); },
        focus() { page.document.activeElement = this; }
    });
    vm.runInContext(script, page);
    return page;
}

function createStreamingConsole(onProgress) {
    const frames = [];
    const page = createTreePage(logScript);
    page.requestAnimationFrame = fn => frames.push(fn);
    const button = page.document.createElement("button");
    const output = page.document.createElement("div");
    output.scrollHeight = 45;
    const logger = page.WhalgebraUI.createLogConsole(output, {autoScrollButton: button, onProgress});
    return {page, logger, frames, button, output};
}

test("Progress counts case outcomes per run independently of clearing visible rows", async () => {
    const counts = [];
    const {page, logger, frames} = createStreamingConsole((...values) => counts.push(values));
    vm.runInContext(await readScript("json_tree"), page);
    const add = (result) => logger.queueLog("LOG", [`%c[${result}]%c Case`, "", "", {}]);
    add("Failed");
    add("Passed");
    logger.queueLog("INFO", "Title");
    assert.deepEqual(counts, []);
    frames.shift()();
    logger.clearLog();
    add("Passed");
    logger.addDivider();
    add("Passed");
    frames.shift()();
    assert.deepEqual(counts, [[1, 1], [2, 1], [1, 0]]);
});

test("Streamed rows are grouped in order, including the last rows before a status message", () => {
    const {logger, frames, button, output} = createStreamingConsole();
    for (let i = 0; i < 101; i++) logger.queueLog("LOG", "Row " + i);
    assert.equal(frames.length, 1);
    button.click();
    frames.shift()();
    assert.equal(output.scrollTop, undefined);
    assert.ok(output.childElementCount > 1 && output.childElementCount < 10);
    const messages = () => output.childNodes.flatMap(group =>
        group.childNodes.map(row => row.childNodes[1].childNodes[0].textContent));
    assert.deepEqual(messages(), Array.from({length: 101}, (_, i) => "Row " + i));
    logger.queueLog("LOG", "Final row");
    assert.equal(messages().length, 101);
    logger.addLog("SYS", "Test cancelled.", "warn");
    const last = output.childNodes.pop();
    assert.equal(last.childNodes[1].childNodes[0].textContent, "Test cancelled.");
    assert.equal(messages().at(-1), "Final row");
    button.click();
    frames.shift()();
    assert.equal(output.scrollTop, output.scrollHeight);
    assert.equal(messages().length, 102);
});

test("Clearing the console also discards pending rows and detaches the old group", () => {
    const {logger, frames, output} = createStreamingConsole();
    logger.queueLog("LOG", "Old");
    frames.shift()();
    logger.queueLog("LOG", "Pending");
    logger.clearLog();
    logger.queueLog("LOG", "New");
    frames.shift()();
    assert.equal(output.childElementCount, 2);
    const [cleared, group] = output.childNodes;
    assert.equal(cleared.childNodes[1].childNodes[0].textContent, "Console cleared.");
    assert.equal(group.childElementCount, 1);
    assert.equal(group.childNodes[0].childNodes[1].childNodes[0].textContent, "New");
});

test("A failed case keeps its title as text and creates its details only on demand", async () => {
    const {page, logger, frames, output} = createStreamingConsole();
    vm.runInContext(await readScript("json_tree"), page);
    let reads = 0;
    const data = {get Actual() { reads++; return "<svg>"; }};
    logger.queueLog("LOG", ["%c[Failed]%c Case 7: <img> %c", "color: red", "", data]);
    frames.shift()();
    const row = output.childNodes[0].childNodes[0];
    const [meta, content] = row.childNodes;
    assert.match(row.className, /log-row-error/u);
    assert.equal(meta.childNodes.at(-1).textContent, "[Failed]");
    const [title, toggle] = content.childNodes;
    assert.equal(title.textContent, "Case 7: <img> %c");
    assert.equal(toggle["aria-expanded"], "false");
    assert.equal(content.childElementCount, 2);
    assert.equal(reads, 0);
    toggle.click();
    assert.equal(toggle["aria-expanded"], "true");
    const fields = content.childNodes[2];
    assert.equal(fields.childNodes[0].childNodes.at(-1).textContent, '"<svg>"');
    toggle.click();
    assert.equal(fields.hidden, true);
    toggle.click();
    assert.equal(fields.hidden, false);
    assert.equal(reads, 1);
});

test("Collapsed JSON does not access values and expansion reads one page at a time", async () => {
    const page = createTreePage(await readScript("json_tree"));
    let reads = 0;
    const data = {};
    for (let i = 0; i < 450; i++) {
        Object.defineProperty(data, i, {enumerable: true, get() { reads++; return i; }});
    }
    const [header, children] = page.WhalgebraUI.JsonTree.create(data).childNodes;
    assert.equal(reads, 0);
    header.click();
    assert.equal(reads, 200);
    assert.equal(header["aria-expanded"], "true");
    children.childNodes.at(-1).click();
    assert.equal(reads, 400);
    assert.equal(page.document.activeElement, children.childNodes[200]);
    children.childNodes.at(-1).click();
    assert.equal(children.childNodes.length, 450);
    assert.equal(children.childNodes.at(-1).childNodes.at(-1).textContent, "449");
    header.click();
    header.click();
    assert.equal(reads, 450);
});

test("JSON trees distinguish cycles from shared references and keep markup as text", async () => {
    const page = createTreePage(await readScript("json_tree"));
    const item = {
        get unavailable() { throw new Error("Unavailable"); },
        message: "<img onerror=alert(1)>"
    };
    const values = [item, item];
    values.push(values);
    const [header, children] = page.WhalgebraUI.JsonTree.create(values).childNodes;
    header.click();
    const [first, second, cycle] = children.childNodes;
    for (const node of [first, second]) {
        node.childNodes[0].click();
        const [unavailable, message] = node.childNodes[1].childNodes;
        assert.equal(unavailable.childNodes.at(-1).textContent, "[Read failed: Unavailable]");
        const leaf = message.childNodes.at(-1);
        assert.equal(leaf.textContent, JSON.stringify(item.message));
    }
    assert.equal(cycle.childNodes.at(-1).textContent, "[Circular]");
});

test("批量日志每帧最多读取一次滚动高度，暂停时不会被已排队的更新拉回末尾", () => {
    const frames = [];
    const element = () => ({
        childNodes: [],
        appendChild(node) {
            this.childNodes.push(node);
        },
        append(...nodes) {
            this.childNodes.push(...nodes);
        }
    });
    const page = createPage({requestAnimationFrame: (callback) => frames.push(callback)});
    page.document.createElement = element;
    vm.runInContext(logScript, page);
    let reads = 0;
    const output = element();
    Object.defineProperty(output, "scrollHeight", {get: () => ++reads});
    const button = {
        addEventListener(_, fn) {
            this.click = fn;
        }, setAttribute() {
        }
    };
    const logger = page.WhalgebraUI.createLogConsole(output, {autoScrollButton: button});
    for (let i = 0; i < 1_000; i += 1) {
        logger.addLog("INFO", `文件 %c${i}.svg`);
    }
    assert.equal(output.childNodes.length, 1_000);
    assert.equal(output.childNodes[0].childNodes[1].childNodes[0].textContent, "文件 %c0.svg");
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.equal(reads, 1);
    logger.addLog("INFO", "追加一行");
    button.click();
    frames.shift()();
    assert.equal(reads, 1);
    button.click();
    frames.shift()();
    assert.equal(reads, 2);
});
