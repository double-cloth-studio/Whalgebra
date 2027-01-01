import assert from "node:assert/strict";
import test from "node:test";
import {isDeepStrictEqual} from "node:util";
import {runCaseSteps} from "../browser/case_steps.js";
import {loadWhalgebraTestSuites, test as run} from "../browser/test_logic.js";
import {fetchCases} from "./helpers/browser_test_harness.js";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

const suite = {id: 3, title: "错误分支", file: "errors.json", includeInAll: true};
const initial = {globalCalcAccuracy: 36, outputAccuracy: 12, globalPrintMode: "polar"};
const logger = {
    log() {
    }
};

function readSuite(entry, cases) {
    return (url) => Response.json(url.endsWith("test_suites.json") ? [entry] : cases);
}

test("清单读取失败、格式错误或编号重复时报告来源，修正后可重试", async () => {
    let response;
    const fetch = () => response;
    for (response of [new Response("", {status: 404}), new Response("bad"), Response.json([]),
        Response.json([suite, suite]), Response.json([{...suite, id: 99}]),
        Response.json([{...suite, file: "a:b.json"}]), Response.json([{...suite, file: "a\0b.json"}]), Response.json([{...suite, id: 9, file: null}])]) {
        await assert.rejects(loadWhalgebraTestSuites({fetch}), /test_suites\.json/u);
    }
    response = Response.json([suite]);
    assert.deepEqual(await loadWhalgebraTestSuites({fetch}), [suite]);
    await assert.rejects(loadWhalgebraTestSuites({fetch, signal: AbortSignal.abort()}), {name: "AbortError"});
});

test("Concurrent manifest reads share work, release failures and isolate cancellation", async () => {
    let requests = 0;
    let ready = false;
    const fetch = async () => {
        requests += 1;
        return ready ? Response.json([suite]) : new Response("bad");
    };
    const load = (signal) => loadWhalgebraTestSuites({fetch, signal});
    const failed = await Promise.allSettled([load(), load()]);
    assert.deepEqual(failed.map((item) => item.status), ["rejected", "rejected"]);
    assert.equal(requests, 1);
    ready = true;
    const controller = new AbortController();
    const cancellable = load(controller.signal);
    const first = load();
    const second = load();
    controller.abort();
    await assert.rejects(cancellable, {name: "AbortError"});
    assert.equal(await first, await second);
    assert.equal(requests, 3);
    assert.equal(await load(), await first);
    assert.equal(requests, 3);
});

test("Malformed callback definitions cannot satisfy throws assertions", () => {
    for (const sequence of [null, {}, [true], [{steps: {}}], [{steps: [null]}], [{result: 1, error: "bad"}]]) {
        const steps = [
            {let: "callback", value: {$sequence: sequence}},
            {actual: {$call: "callback"}, compare: "throws", expected: ""}
        ];
        assert.equal(runCaseSteps({}, {steps}, isDeepStrictEqual).pass, false);
    }
});

test("Freezing a wrapper must not freeze the shared configuration", () => {
    const CalcConfig = {...initial};
    const steps = [
        {let: "input", value: {$freeze: {nested: {$ref: "CalcConfig"}}}},
        {actual: 1, expected: 1}
    ];
    assert.equal(runCaseSteps({CalcConfig}, {steps}, isDeepStrictEqual).pass, false);
    assert.equal(Object.isFrozen(CalcConfig), false);
});

test("空用例、缺少期望值和未知编号不会通过，运行后恢复配置", async () => {
    const frame = {contentWindow: {MathPlus: {}, CalcConfig: {...initial}}};
    for (const cases of [[], {cases: []}, {}, [{description: ["缺少期望值"]}],
        [{description: ["步骤为空"], steps: []}], [{description: ["类型错误"], coeffs: "12", expected: {}}],
        [{description: ["重复定义"], steps: [{actual: 1, expected: 1}], expected: 2}]]) {
        await assert.rejects(run(3, frame, {fetch: readSuite(suite, cases)}), /errors\.json/u);
        assert.deepEqual(frame.contentWindow.CalcConfig, initial);
    }
    await assert.rejects(run(10, frame, {fetch: readSuite(suite)}), /Unknown suite ID: 10/u);
    const fetch = readSuite({...suite, id: 4}, [{description: ["未知函数"], function: "unknown", expected: {}}]);
    await assert.rejects(run(4, frame, {fetch}), /MathPlus/u);
});

test("全量模式必须选择测试集，同一个计算核心拒绝并发运行", async () => {
    const win = await createCalcCoreWindow();
    const frame = {contentWindow: win};
    win.CalcConfig.globalCalcAccuracy = 36;
    let finishFetch;
    const fetch = () => new Promise((resolve) => {
        finishFetch = resolve;
    });
    const pending = run(0, frame, {fetch});
    await assert.rejects(run(3, frame), /A test is already running/u);
    finishFetch(Response.json([{...suite, includeInAll: false}]));
    await assert.rejects(pending, /No suites selected for the full run/u);
    assert.equal(win.CalcConfig.globalCalcAccuracy, 36);
    await assert.rejects(run(0, frame, {fetch}), /No suites selected for the full run/u);
    assert.match(win.WorkerTools.exec("1+[i]", {printMode: "polar"}).result, /\[toPolar\]/u);
});

test("步骤断言要求完整字段，回调返回值能读取参数和本地变量", () => {
    assert.equal(runCaseSteps({}, {steps: [{}]}, isDeepStrictEqual).pass, false);
    const win = {tool: Object.create({echo: (value) => value})};
    const steps = [
        {let: "calls", value: {$spy: "tool.echo"}},
        {
            let: "callback", value: {
                $sequence: [{
                    steps: [{let: "first", value: {$ref: "args.0"}}],
                    result: {$ref: "first"}
                }]
            }
        },
        {actual: {$call: "tool.echo", args: [{$call: "callback", args: [42]}]}, expected: 42},
        {actual: {$ref: "calls.0.result"}, expected: 42}
    ];
    const result = runCaseSteps(win, {steps}, isDeepStrictEqual);
    assert.equal(result.pass, true, result.error);
    assert.equal(Object.hasOwn(win.tool, "echo"), false);
});

test("不同读取器隔离缓存，缓存配置不可变，Node 读取仅支持用例文件", async () => {
    const fetch = readSuite({...suite, calcConfig: {calcAcc: 40}});
    const [first, second] = await Promise.all([
        loadWhalgebraTestSuites({fetch}),
        loadWhalgebraTestSuites({fetch: readSuite({...suite, id: 2})})
    ]);
    assert.equal(first[0].id, 3);
    assert.equal(second[0].id, 2);
    assert.equal(await loadWhalgebraTestSuites({fetch}), first);
    assert.throws(() => {
        first[0].calcConfig.calcAcc = 10;
    }, TypeError);
    for (const file of ["../cases/a/b.json", "../cases/a%2Fb.json", "../cases/a%5Cb.json", "../cases/x%3Ay.json"]) {
        await assert.rejects(fetchCases(file), /不支持的 URL/u);
    }
});

test("清单读取超时和主动取消分别报告，失败后同一读取器可恢复", async (t) => {
    let expire;
    t.mock.method(globalThis, "setTimeout", (callback) => {
        expire = callback;
    });
    let ready = false;
    const fetch = (url, {signal}) => ready ? Response.json([suite])
                                           : new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const timeout = loadWhalgebraTestSuites({fetch});
    expire();
    await assert.rejects(timeout, /test_suites\.json timed out after 15000 ms/u);
    const controller = new AbortController();
    const pending = loadWhalgebraTestSuites({fetch, signal: controller.signal});
    controller.abort();
    await assert.rejects(pending, {name: "AbortError"});
    ready = true;
    assert.deepEqual(await loadWhalgebraTestSuites({fetch}), [suite]);
});

test("取消等待中的 Worker 调用，恢复结束前保留互斥并在结束后允许重跑", async () => {
    const controller = new AbortController();
    const fetch = readSuite(suite, [{description: ["取消"], coeffs: ["x"], expected: {error: "取消"}}]);
    let notifyStart, rejectTask, finishCancel;
    const started = new Promise((resolve) => {
        notifyStart = resolve;
    });
    const WorkerTools = {
        exec: () => new Promise((resolve, reject) => {
            rejectTask = reject;
            notifyStart();
        }),
        cancelWorker: () => new Promise((resolve) => {
            rejectTask(new Error("取消"));
            finishCancel = resolve;
        })
    };
    const frame = {contentWindow: {MathPlus: {}, CalcConfig: {...initial}, WorkerTools}};
    const pending = run(3, frame, {fetch, signal: controller.signal, logger});
    await started;
    controller.abort();
    await assert.rejects(run(3, frame, {fetch}), /A test is already running/u);
    finishCancel();
    await assert.rejects(pending, {name: "AbortError"});
    assert.deepEqual(frame.contentWindow.CalcConfig, initial);
    WorkerTools.exec = () => {
        throw new Error("取消");
    };
    assert.equal(await run(3, frame, {fetch, logger}), true);
});

test("逐层覆盖配置，连续用例不重复写入，失败后仍检查其余用例", async () => {
    const writes = [];
    const CalcConfig = {
        ...initial,
        setAccuracy(calcAcc, outputAcc) {
            this.globalCalcAccuracy = calcAcc;
            this.outputAccuracy = outputAcc;
            writes.push([calcAcc, outputAcc]);
        }
    };
    const WorkerTools = {exec: (expr, options) => [options.calcAcc, options.outputAcc, options.printMode]};
    const frame = {contentWindow: {MathPlus: {}, CalcConfig, WorkerTools}};
    const entry = {description: ["配置"], coeffs: ["x"], expected: [120, 8, "polar"]};
    const fetch = readSuite({...suite, calcConfig: {calcAcc: 120, outputAcc: 24}}, {
        config: {outputAcc: 8, printMode: "polar"},
        cases: [entry, entry, {...entry, calcAcc: 50, expected: null}, entry]
    });
    const logs = [];
    assert.equal(await run(3, frame, {fetch, logger: {log: (...args) => logs.push(args.at(-1))}}), false);
    assert.deepEqual(logs.map((item) => item.Actual), [entry.expected, entry.expected, [50, 8, "polar"], entry.expected]);
    assert.equal(logs[2].Expected, null);
    assert.deepEqual(writes, [[220, 0.9], [120, 8], [50, 8], [120, 8], [36, 12]]);
    assert.equal(CalcConfig.globalPrintMode, initial.globalPrintMode);
});

test("缺失引用、错误步骤和拼错的指令不会被误认为相等或预期异常", () => {
    for (const actual of [{$ref: "missing"}, {$get: {value: {}, path: "missing"}}, {$number: "typo"},
        {$number: null}, {$bigint: "not-an-integer"}, {$bigint: 1.5}, {$bigint: ""}, {$bigint: false},
        {$typo: "x"}, {$number: "1", $bigint: "1"}, {$map: {items: {}, as: "x", value: 1}}]) {
        const byValue = runCaseSteps({}, {steps: [{actual, expected: actual}]}, isDeepStrictEqual);
        const byError = runCaseSteps({}, {steps: [{actual, compare: "throws", expected: ""}]}, isDeepStrictEqual);
        assert.equal(byValue.pass, false);
        assert.equal(byError.pass, false);
    }
});

test("步骤出错后恢复监听的方法描述符和临时只读配置", () => {
    const win = {
        CalcConfig: {...initial}, tool: {
            get echo() {
                return (value) => value;
            }
        }
    };
    const before = Object.getOwnPropertyDescriptors(win.tool);
    const steps = [{let: "calls", value: {$spy: "tool.echo"}}, {actual: {$ref: "missing"}, expected: true}];
    const result = runCaseSteps(win, {steps, readonlyConfig: true}, isDeepStrictEqual);
    assert.equal(result.pass, false);
    assert.deepEqual(Object.getOwnPropertyDescriptors(win.tool), before);
    assert.deepEqual(Object.getOwnPropertyDescriptors(win.CalcConfig), Object.getOwnPropertyDescriptors(initial));
});

test("步骤只访问计算导出，不经 iframe 全局或原型链查找其他方法", async () => {
    let hostCalls = 0;
    const win = {
        CalcConfig: {...initial}, MathPlus: {}, hostOnly() {
            hostCalls++;
        }
    };
    const cases = ["hostOnly", "MathPlus.constructor", "MathPlus.__proto__", "Object.getPrototypeOf"]
        .map((method) => ({description: [method], steps: [{actual: {$call: method}, expected: 1}]}));
    const fetch = readSuite({...suite, id: 4}, cases);
    const results = [];
    const logger = {log: (...args) => results.push(args.at(-1).Actual)};
    assert.equal(await run(4, {contentWindow: win}, {fetch, logger}), false);
    assert.equal(hostCalls, 0);
    assert.equal(results.length, cases.length);
    for (const result of results) {
        assert.match(result.error, /Unknown step variable|Invalid step reference/u);
    }
});

test("性能基准实际调用次数与日志中的循环次数一致", async () => {
    const calls = {pow: 0, fact: 0};
    const MathPlus = {pow: () => ++calls.pow, fact: () => ++calls.fact};
    const win = {CalcConfig: {...initial}, MathPlus, ComplexNumber: String};
    const fetch = readSuite({...suite, id: 9, file: null, includeInAll: false});
    const logs = [];
    const logger = {
        info() {
        }, log: (title, info) => logs.push(info)
    };
    assert.equal(await run(9, {contentWindow: win}, {fetch, logger}), true);
    assert.deepEqual(logs.map((item) => item.LoopCount), [111, 111]);
    assert.deepEqual(calls, {pow: 111, fact: 111});
    assert.deepEqual(win.CalcConfig, initial);
});
