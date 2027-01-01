import {createStepScope, runCaseSteps} from "./case_steps.js";

const TEST_SUITES_URL = "../cases/test_suites.json";
const FETCH_TIMEOUT_MS = 15_000;
const UI_SLICE_MS = 8;
const LOG_STYLE_PASS = "color: #34D399; font-weight: bold";
const LOG_STYLE_FAIL = "color: #F87171; font-weight: bold";
const BENCHMARK_LOOP_COUNT = 111;
const BENCHMARK_YIELD_INTERVAL = 8;
const DEFAULT_TEST_CALC_CONFIG = Object.freeze({
    globalCalcAccuracy: 220,
    outputAccuracy: 0.9,
    globalPrintMode: "algebra"
});
const CALC_CONFIG_ALIASES = Object.freeze({
    globalCalcAccuracy: Object.freeze(["globalCalcAccuracy", "calcAcc"]),
    outputAccuracy: Object.freeze(["outputAccuracy", "outputAcc"]),
    globalPrintMode: Object.freeze(["globalPrintMode", "printMode"])
});
const suitesByReader = new WeakMap();
const pendingSuites = new WeakMap();
const runningEngines = new WeakSet();

function createLogger(logger = console) {
    const fallback = console;
    const log = typeof logger?.log === "function" ? logger.log.bind(logger) : fallback.log.bind(fallback);
    const info = typeof logger?.info === "function" ? logger.info.bind(logger) : log;
    return Object.freeze({log, info});
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export async function loadWhalgebraTestSuites({signal, fetch: read = globalThis.fetch} = {}) {
    throwIfAborted(signal);
    if (suitesByReader.has(read)) {
        return suitesByReader.get(read);
    }
    // 有取消信号的调用独立读取，避免任一调用中止其他执行器的请求。
    if (signal) {
        return readSuites(read, signal);
    }
    if (pendingSuites.has(read)) {
        return pendingSuites.get(read);
    }
    const pending = readSuites(read);
    pendingSuites.set(read, pending);
    try {
        return await pending;
    } finally {
        pendingSuites.delete(read);
    }
}

async function readSuites(read, signal) {
    const suites = await fetchJson(TEST_SUITES_URL, read, signal);
    throwIfAborted(signal);
    if (suitesByReader.has(read)) {
        return suitesByReader.get(read);
    }
    if (!Array.isArray(suites) || suites.length === 0) {
        throw new Error(`${TEST_SUITES_URL} must contain a non-empty suite array.`);
    }
    const ids = new Set();
    for (const suite of suites) {
        if (!isPlainObject(suite) || !(caseRunners.has(suite.id) || suite.id === BENCHMARK_ID) || ids.has(suite.id)) {
            throw new Error(`${TEST_SUITES_URL} has an invalid or duplicate suite ID: ${suite?.id}`);
        }
        const validFile = suite.id === BENCHMARK_ID ? suite.file === null && !suite.includeInAll
                                                    : typeof suite.file === "string" && /^[^/\\:\x00-\x1f]+\.json$/u.test(suite.file);
        if (!validFile || typeof suite.includeInAll !== "boolean" || typeof suite.title !== "string" || !suite.title.trim()) {
            throw new Error(`${TEST_SUITES_URL} has an invalid title, filename or includeInAll flag for suite ${suite.id}.`);
        }
        Object.freeze(suite.calcConfig);
        Object.freeze(suite.config);
        ids.add(suite.id);
    }
    const cachedSuites = Object.freeze(suites.map((suite) => Object.freeze(suite)));
    suitesByReader.set(read, cachedSuites);
    if (read === globalThis.fetch) {
        globalThis.WhalgebraTestSuites = cachedSuites;
    }
    return cachedSuites;
}

function createAbortError() {
    const error = new Error("Test cancelled.");
    error.name = "AbortError";
    return error;
}

function throwIfAborted(signal) {
    if (signal?.aborted) {
        throw createAbortError();
    }
}

function getNestedCalcConfigSource(source) {
    if (!isPlainObject(source)) {
        return null;
    }
    if (isPlainObject(source.calcConfig)) {
        return source.calcConfig;
    }
    if (isPlainObject(source.config)) {
        return source.config;
    }
    return null;
}

function readConfigValue(source, aliases) {
    for (const key of aliases) {
        if (Object.hasOwn(source, key) && source[key] !== undefined) {
            return source[key];
        }
    }
    return undefined;
}

export function parseCalcConfigFromJson(...sources) {
    const config = {...DEFAULT_TEST_CALC_CONFIG};
    for (const source of sources) {
        if (!isPlainObject(source)) {
            continue;
        }
        const configSource = getNestedCalcConfigSource(source) ?? source;
        for (const [key, aliases] of Object.entries(CALC_CONFIG_ALIASES)) {
            const value = readConfigValue(configSource, aliases);
            if (value !== undefined) {
                config[key] = value;
            }
        }
    }
    return config;
}

function captureCalcConfig(win) {
    return {
        globalCalcAccuracy: win.CalcConfig.globalCalcAccuracy,
        outputAccuracy: win.CalcConfig.outputAccuracy,
        globalPrintMode: win.CalcConfig.globalPrintMode
    };
}

function applyCalcConfig(target, {globalCalcAccuracy, outputAccuracy, globalPrintMode}) {
    // 每次写入都会触发 Worker 同步。精度成对更新，避免中间值影响输出上限。
    if (target.globalCalcAccuracy !== globalCalcAccuracy || target.outputAccuracy !== outputAccuracy) {
        if (typeof target.setAccuracy === "function") {
            target.setAccuracy(globalCalcAccuracy, outputAccuracy);
        } else {
            target.globalCalcAccuracy = globalCalcAccuracy;
            target.outputAccuracy = outputAccuracy;
        }
    }
    if (target.globalPrintMode !== globalPrintMode) {
        target.globalPrintMode = globalPrintMode;
    }
}

export function assignCalcConfigFromJson(win, ...sources) {
    const config = parseCalcConfigFromJson(...sources);
    applyCalcConfig(win.CalcConfig, config);
    return config;
}

async function yieldToUi(signal) {
    throwIfAborted(signal);
    // 后台标签页可能暂停动画帧，任务队列仍能处理取消与清理。
    await new Promise((resolve) => typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0));
    throwIfAborted(signal);
}

function deepEqual(obj1, obj2) {
    if (obj1 === obj2) {
        return true;
    }
    if (typeof obj1 === "number" && typeof obj2 === "number" && Number.isNaN(obj1) && Number.isNaN(obj2)) {
        return true;
    }
    if (obj1 === null || typeof obj1 !== "object" || obj2 === null || typeof obj2 !== "object") {
        return false;
    }
    const tag = Object.prototype.toString.call(obj1);
    if (tag !== Object.prototype.toString.call(obj2)) {
        return false;
    }
    if (tag === "[object Date]") {
        return obj1.getTime() === obj2.getTime();
    }
    if (Array.isArray(obj1) && obj1.length !== obj2.length) {
        return false;
    }
    const keys1 = Object.keys(obj1);
    const keys2 = Object.keys(obj2);
    if (keys1.length !== keys2.length) {
        return false;
    }
    for (const key of keys1) {
        if (!Object.hasOwn(obj2, key) || !deepEqual(obj1[key], obj2[key])) {
            return false;
        }
    }
    return true;
}

async function fetchJson(url, read, signal) {
    throwIfAborted(signal);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, {once: true});
    const timeout = setTimeout(abort, FETCH_TIMEOUT_MS);
    try {
        const response = await read(url, {signal: controller.signal, cache: "no-store"});
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const json = await response.json();
        throwIfAborted(controller.signal);
        return json;
    } catch (error) {
        throwIfAborted(signal);
        if (controller.signal.aborted) {
            throw new Error(`Reading ${url} timed out after ${FETCH_TIMEOUT_MS} ms.`, {cause: error});
        }
        throw new Error(`Could not read ${url}: ${error?.message ?? String(error)}`, {cause: error});
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
    }
}

async function loadConfiguredSuiteCases(suite, {win, fetch: read, signal}) {
    const json = await fetchJson(`../cases/${encodeURIComponent(suite.file)}`, read, signal);
    const cases = Array.isArray(json) ? json : json?.cases;
    if (!Array.isArray(cases) || cases.length === 0) {
        throw new Error(`${suite.file} must contain a non-empty case array.`);
    }
    for (const [index, item] of cases.entries()) {
        const location = `${suite.file} case ${index + 1}`;
        if (!isPlainObject(item) || !Array.isArray(item.description) || typeof item.description[0] !== "string"
            || !item.description[0].trim()) {
            throw new Error(`${location} needs a description.`);
        }
        if (Object.hasOwn(item, "steps")) {
            if (!Array.isArray(item.steps) || item.steps.length === 0 || Object.hasOwn(item, "expected")) {
                throw new Error(`${location} requires non-empty steps with assertions inside them.`);
            }
            if (Object.hasOwn(item, "readonlyConfig") && typeof item.readonlyConfig !== "boolean") {
                throw new Error(`${location} requires a boolean readonlyConfig.`);
            }
            continue;
        }
        if (!Object.hasOwn(item, "expected")) {
            throw new Error(`${location} has no expected value.`);
        }
        if (suite.id === MATH_PLUS_ID) {
            if (typeof item.function !== "string" || !Object.hasOwn(win.MathPlus, item.function)
                || typeof win.MathPlus[item.function] !== "function" || !Array.isArray(item.args ?? [])) {
                throw new Error(`${location} has an invalid MathPlus function or argument list.`);
            }
        } else if (!Array.isArray(item.coeffs) || item.coeffs.length === 0) {
            throw new Error(`${location} requires a non-empty coeffs array.`);
        }
    }
    return {cases, baseConfig: parseCalcConfigFromJson(suite, json)};
}

function createTestLogger(outputLogger) {
    return (title, pass, input, expected, actual, extra = {}) => {
        const logData = {Input: input, Expected: expected, Actual: actual, ...extra};
        if (pass) {
            outputLogger.log(`%c[Passed]%c ${title}`, LOG_STYLE_PASS, "", logData);
        } else {
            outputLogger.log(`%c[Failed]%c ${title}`, LOG_STYLE_FAIL, "", logData);
        }
    };
}

function createCalcOptions(win, c) {
    return {
        calcAcc: c.coeffs[1] ?? win.CalcConfig.globalCalcAccuracy,
        outputAcc: c.coeffs[2] ?? win.CalcConfig.outputAccuracy,
        printMode: win.CalcConfig.globalPrintMode,
        calcMode: c.coeffs[3],
        outputMode: c.coeffs[4],
        f: c.coeffs[5],
        g: c.coeffs[6]
    };
}

async function callWorker({win, signal}, method, ...args) {
    throwIfAborted(signal);
    const tools = win.WorkerTools;
    if (!signal || typeof tools.cancelWorker !== "function") {
        return tools[method](...args);
    }

    // 仅在等待本次 Worker 调用时监听取消。重启或探测完成前不能放行下一轮测试。
    let cancellation;
    const cancel = () => {
        cancellation = Promise.resolve().then(() => tools.cancelWorker()).then(
            () => null,
            (cause) => new Error(`Worker cancellation failed: ${cause?.message ?? String(cause)}`, {cause})
        );
    };
    signal.addEventListener("abort", cancel, {once: true});
    try {
        return await tools[method](...args);
    } finally {
        signal.removeEventListener("abort", cancel);
        if (cancellation) {
            const error = await cancellation;
            if (error) {
                throw error;
            }
        }
        throwIfAborted(signal);
    }
}

async function runExpression(context, c) {
    const {win} = context;
    const opts = createCalcOptions(win, c);
    const actual = await callWorker(context, "exec", c.coeffs[0], opts);
    let idealPass = true;
    if (win.Public && (opts.outputMode ?? "output") === "output") {
        const mid = await callWorker(context, "exec", c.coeffs[0], {...opts, outputMode: "mid"});
        const restored = new win.ComplexNumber(mid.result, {noiseMag: mid.noiseMag});
        const idealized = win.Public.idealizationToString(restored, {acc: opts.outputAcc, printMode: opts.printMode});
        idealPass = idealized === actual.result;
    }

    let referencePass = true;
    if (c.referenceExpr) {
        const reference = await callWorker(context, "exec", c.referenceExpr, opts);
        const echoed = await callWorker(context, "exec", actual.expr, opts);
        const [placeholder, syntaxExpr] = win.MathPlus.calc(c.coeffs[0], {
            mode: "syntaxCheck", acc: opts.calcAcc
        });
        referencePass = reference.result === c.expected.result && echoed.result === c.expected.result
            && placeholder.toString() === "0" && placeholder.acc === opts.calcAcc && syntaxExpr === c.expected.expr;
    }
    return {
        actual,
        pass: deepEqual(c.expected, actual) && idealPass && referencePass,
        extra: {MidResultCheck: idealPass, ReferenceCheck: referencePass}
    };
}

function createPerformanceBenchmarks(win) {
    const num1 = new win.ComplexNumber("23.4-42.8[i]");
    const num2 = new win.ComplexNumber("-12.43+3.21[i]");
    return [
        {
            name: "Pow",
            run: () => win.MathPlus.pow(num1, num2),
            args: [num1, num2]
        },
        {
            name: "Fact",
            run: () => win.MathPlus.fact(num2),
            args: [num2]
        }
    ];
}

async function runPerformanceBenchmark(win, signal, outputLogger) {
    outputLogger.info("--- Performance benchmark ---");

    for (const item of createPerformanceBenchmarks(win)) {
        let totalTime = 0;
        let actual;

        for (let i = 0; i < BENCHMARK_LOOP_COUNT; i++) {
            if (i % BENCHMARK_YIELD_INTERVAL === 0) {
                await yieldToUi(signal);
            }
            const start = performance.now();
            actual = item.run();
            totalTime += performance.now() - start;
            throwIfAborted(signal);
        }

        throwIfAborted(signal);
        outputLogger.log(`${item.name}:`, {
            LoopCount: BENCHMARK_LOOP_COUNT,
            Input: item.args.map((arg) => arg.toString()),
            Actual: actual.toString(),
            Time: `Mean time per call: ${(totalTime / BENCHMARK_LOOP_COUNT).toFixed(3)}ms`
        });
        await yieldToUi(signal);
    }
}

function resolveMathPlusCaseValue(win, value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return value;
    }
    if (Object.hasOwn(value, "expr")) {
        return win.MathPlus.calc(value.expr)[0];
    }
    if (Object.hasOwn(value, "constant")) {
        return new win.ComplexNumber(win.CalcConfig.constants[value.constant]);
    }
    return value;
}

function serializeMathPlusValue(win, value) {
    const options = {
        acc: win.CalcConfig.outputAccuracy,
        printMode: win.CalcConfig.globalPrintMode
    };
    if (Array.isArray(value) && value.length === 2 && win.Public?.typeOf(value[0]) === "complexnumber") {
        return {
            result: win.Public.idealizationToString(value[0], options),
            expr: value[1]
        };
    }
    return win.Public.idealizationToString(value, options);
}

function runMathPlus({win}, c) {
    const args = (c.args ?? []).map((value) => resolveMathPlusCaseValue(win, value));
    return serializeMathPlusValue(win, win.MathPlus[c.function](...args));
}

function expectedCase(calculate) {
    return async (context, c) => {
        let actual;
        try {
            actual = await calculate(context, c);
        } catch (error) {
            if (context.signal?.aborted) {
                throw error;
            }
            actual = {error: error?.message ?? String(error)};
        }
        return {actual, pass: deepEqual(c.expected, actual)};
    };
}

const MATH_PLUS_ID = 4;
const BENCHMARK_ID = 9;
const caseRunners = new Map([
    [1, runExpression],
    [2, runExpression],
    [3, expectedCase((ctx, c) => callWorker(ctx, "exec", c.coeffs[0], createCalcOptions(ctx.win, c)))],
    [MATH_PLUS_ID, expectedCase(runMathPlus)],
    [5, expectedCase((ctx, c) => callWorker(ctx, "powerFunctionAnalysis", c.coeffs, c.functions))],
    [6, expectedCase((ctx, c) => callWorker(ctx, "radicalFunctionAnalysis", ...c.coeffs))],
    [7, expectedCase((ctx, c) => callWorker(ctx, "valueList", ...c.coeffs))],
    [8, expectedCase((ctx, c) => callWorker(ctx, "statisticsCalc", ...c.coeffs))]
]);

function runSteps(scope, c) {
    const actual = runCaseSteps(scope, c, deepEqual);
    return {actual, pass: actual.pass, expected: actual.checks.map((check) => check.expected)};
}

async function runSuite(suite, context) {
    const {win, signal, logger, logResult} = context;
    if (suite.id === BENCHMARK_ID) {
        assignCalcConfigFromJson(win, suite);
        await runPerformanceBenchmark(win, signal, logger);
        return true;
    }
    const {cases, baseConfig} = await loadConfiguredSuiteCases(suite, context);
    const run = caseRunners.get(suite.id);
    const mathPlus = suite.id === MATH_PLUS_ID;
    let allPass = true;
    let lastYield = performance.now();
    for (const [index, c] of cases.entries()) {
        throwIfAborted(signal);
        assignCalcConfigFromJson(win, baseConfig, mathPlus ? getNestedCalcConfigSource(c) : c);
        const result = c.steps ? runSteps(context.stepScope, c) : await run(context, c);
        throwIfAborted(signal);

        const prefix = mathPlus ? `${c.function ?? "core"} - ` : "";
        const input = c.steps ?? (suite.id === 6 ? {z: c.coeffs[0], n: c.coeffs[1]} : c.coeffs ?? c.args);
        logResult(`Case ${index + 1}: ${prefix}${c.description[0]}`, result.pass, input,
            c.steps ? result.expected : c.expected, result.actual, result.extra);
        allPass = allPass && result.pass;

        // 逐条检查取消，但只在本批用完时间预算后让出事件循环。
        if (performance.now() - lastYield >= UI_SLICE_MS) {
            await yieldToUi(signal);
            lastYield = performance.now();
        }
    }
    throwIfAborted(signal);
    return allPass;
}

async function runAllIncludedSuites(suites, context) {
    let result = true;
    const runOrder = suites.filter((suite) => suite.includeInAll);
    if (runOrder.length === 0) {
        throw new Error("No suites selected for the full run.");
    }
    for (const suite of runOrder) {
        throwIfAborted(context.signal);
        context.logger.info(`\n============== [${suite.id}] ${suite.title} ==============`);
        const subResult = await runSuite(suite, context);
        result = subResult && result;
        await yieldToUi(context.signal);
    }
    return result;
}

export async function test(mode = 0, engineFrame = document.getElementById("logicEngine"), {
    signal, logger, fetch: read = globalThis.fetch
} = {}) {
    const win = engineFrame?.contentWindow;
    if (!win?.MathPlus || !win.CalcConfig) {
        throw new Error("Calculation engine is not loaded.");
    }
    throwIfAborted(signal);

    const outputLogger = createLogger(logger);
    if (runningEngines.has(win)) {
        throw new Error("A test is already running on this engine.");
    }
    const target = win.CalcConfig;
    const originalCalcConfig = captureCalcConfig(win);
    runningEngines.add(win);
    try {
        assignCalcConfigFromJson(win);
        const context = {
            win,
            stepScope: createStepScope(win),
            signal,
            fetch: read,
            logger: outputLogger,
            logResult: createTestLogger(outputLogger)
        };
        const suites = await loadWhalgebraTestSuites(context);
        throwIfAborted(signal);
        if (mode === 0) {
            return await runAllIncludedSuites(suites, context);
        }
        const suite = suites.find((entry) => entry.id === mode);
        if (!suite) {
            throw new Error(`Unknown suite ID: ${mode}`);
        }
        return await runSuite(suite, context);
    } finally {
        try {
            applyCalcConfig(target, originalCalcConfig);
        } finally {
            runningEngines.delete(win);
        }
    }
}
