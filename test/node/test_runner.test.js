import assert from "node:assert/strict";
import test from "node:test";
import {isDeepStrictEqual} from "node:util";
import {runCaseSteps} from "../browser/case_steps.js";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

const suite = {id: 3, title: "错误分支", file: "errors.json", includeInAll: true};

// 每组清单独立加载，避免成功缓存干扰下一种输入。
function freshRunner(t) {
    return import(`../browser/test_logic.js?test=${encodeURIComponent(t.name)}`);
}

test("清单读取失败、格式错误或编号重复时报告来源，修正后可重试", async (t) => {
    const {loadWhalgebraTestSuites} = await freshRunner(t);
    let response;
    t.mock.method(globalThis, "fetch", () => response);
    for (response of [new Response("", {status: 404}), new Response("bad"), Response.json([]),
        Response.json([suite, suite]), Response.json([{...suite, id: 99}])]) {
        await assert.rejects(loadWhalgebraTestSuites(), /test_suites\.json/u);
    }
    response = Response.json([suite]);
    assert.deepEqual(await loadWhalgebraTestSuites(), [suite]);
    await assert.rejects(loadWhalgebraTestSuites({signal: AbortSignal.abort()}), {name: "AbortError"});
});

test("空用例、缺少期望值和未知编号不会通过，运行后恢复配置", async (t) => {
    const {test: run} = await freshRunner(t);
    const initial = {globalCalcAccuracy: 36, outputAccuracy: 12, globalPrintMode: "polar"};
    const frame = {contentWindow: {MathPlus: {}, CalcConfig: {...initial}}};
    let cases;
    t.mock.method(globalThis, "fetch", (url) => Response.json(url.endsWith("errors.json") ? cases : [suite]));
    for (cases of [[], {cases: []}, {}, [{description: ["缺少期望值"]}]]) {
        await assert.rejects(run(3, frame), /errors\.json/u);
        assert.deepEqual(frame.contentWindow.CalcConfig, initial);
    }
    await assert.rejects(run(10, frame), /未知测试集编号/u);
});

test("全量模式必须选择测试集，同一个计算核心拒绝并发运行", async (t) => {
    const {test: run} = await freshRunner(t);
    const win = await createCalcCoreWindow();
    const frame = {contentWindow: win};
    win.CalcConfig.globalCalcAccuracy = 36;
    let finishFetch;
    t.mock.method(globalThis, "fetch", () => new Promise((resolve) => { finishFetch = resolve; }));
    const pending = run(0, frame);
    await assert.rejects(run(3, frame), /已有测试/u);
    finishFetch(Response.json([{...suite, includeInAll: false}]));
    await assert.rejects(pending, /没有参与/u);
    assert.equal(win.CalcConfig.globalCalcAccuracy, 36);
    await assert.rejects(run(0, frame), /没有参与/u);
    assert.match(win.WorkerTools.exec("1+[i]", {printMode: "polar"}).result, /\[toPolar\]/u);
});

test("步骤断言要求完整字段，回调返回值能读取参数和本地变量", () => {
    assert.equal(runCaseSteps({}, {steps: [{}]}, isDeepStrictEqual).pass, false);
    const win = {tool: Object.create({echo: (value) => value})};
    const steps = [
        {let: "calls", value: {$spy: "tool.echo"}},
        {let: "callback", value: {$sequence: [{
            steps: [{let: "first", value: {$ref: "args.0"}}],
            result: {$ref: "first"}
        }]}},
        {actual: {$call: "tool.echo", args: [{$call: "callback", args: [42]}]}, expected: 42},
        {actual: {$ref: "calls.0.result"}, expected: 42}
    ];
    const result = runCaseSteps(win, {steps}, isDeepStrictEqual);
    assert.equal(result.pass, true, result.error);
    assert.equal(Object.hasOwn(win.tool, "echo"), false);
});
