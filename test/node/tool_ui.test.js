import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {setImmediate} from "node:timers/promises";
import vm from "node:vm";

const readScript = (name) => readFile(new URL(`../../assets/ui/scripts/${name}.js`, import.meta.url), "utf8");
const [sharedScript, toolScript, logScript] = await Promise.all(["shared", "tool_form", "log_console"].map(readScript));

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
        await assert.rejects(readApiResponse(new Response(body)), /无效响应/u);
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
        await assert.rejects(readApiResponse(Response.json(body), options), /无效响应/u);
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

test("文件模式禁用全部服务入口，局域网预览仍允许进入测试控制台", async () => {
    for (const isFile of [true, false]) {
        const status = {dataset: {}, querySelector: () => null};
        const link = () => ({
            enabled: true, removeAttribute() {
                this.enabled = false;
            }, setAttribute() {
            }
        });
        const consoleLink = link();
        const toolLink = link();
        const document = {
            readyState: "complete",
            body: {
                classList: {
                    add() {
                    }
                }
            },
            querySelector: () => status,
            querySelectorAll: (selector) => selector === "[data-server-only=tool]" ? [toolLink] : [consoleLink, toolLink]
        };
        createPage({
            document,
            location: {protocol: isFile ? "file:" : "http:"},
            fetch: async () => Response.json({ok: false, code: "TOOLS_DISABLED_IN_LAN"}, {status: 403})
        });
        await setImmediate();
        assert.equal(status.dataset.state, "warning");
        assert.equal(consoleLink.enabled, !isFile);
        assert.equal(toolLink.enabled, false);
    }
});

function createStorage() {
    const data = new Map();
    return {
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, String(value))
    };
}

function createToolPage(fetch, confirm, {localStorage, svg = false, force = false} = {}) {
    const submitButton = {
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
        querySelector: (name) => name.includes("submit") ? submitButton : retryButton,
        querySelectorAll: (name) => name.includes("checkbox") ? inputs.filter(item => item.type === "checkbox") : inputs,
        addEventListener(_, fn) {
            this.submit = () => fn({
                preventDefault() {
                }
            });
        }
    };
    const page = createPage({
        fetch, confirm, localStorage, FormData: class {
            entries() {
                return inputs.filter(item => item.type === "text").map(item => [item.name, item.value]);
            }
        }
    });
    const nodes = {"[data-tool-form]": form, "[data-tool-log]": log, "[data-tool-status]": status};
    page.document = {querySelector: (name) => nodes[name]};
    page.WhalgebraUI.createLogConsole = () => ({addLog: (tag, text, level) => records.push({tag, text, level})});
    vm.runInContext(toolScript, page);
    return {form, status, submitButton, retryButton, input: inputs[0], inputs, records};
}

const conflict = (code) => Response.json({ok: false, code, error: "目录冲突"}, {status: 409});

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
    assert.match(records[0].text, /核对输出目录/u);
    await form.submit();
    assert.equal(status.dataset.state, "success");
    assert.deepEqual(records.map(({level}) => level), ["info", "info", "success"]);
    assert.equal(records[1].text, "Output to: tmp/[WARN]");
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
