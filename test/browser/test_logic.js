import {runCaseSteps} from "./case_steps.js";

const TEST_SUITES_URL = "../cases/test_suites.json";
const NOOP = () => {
};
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
let cachedSuites;
const runningEngines = new WeakSet();

function createLogger(logger = console) {
    const fallback = console;
    const log = typeof logger?.log === "function" ? logger.log.bind(logger) : fallback.log.bind(fallback);
    const info = typeof logger?.info === "function" ? logger.info.bind(logger) : log;
    const warn = typeof logger?.warn === "function" ? logger.warn.bind(logger) : log;
    const error = typeof logger?.error === "function" ? logger.error.bind(logger) : log;
    return Object.freeze({log, info, warn, error});
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export async function loadWhalgebraTestSuites({signal} = {}) {
    throwIfAborted(signal);
    if (cachedSuites) {
        return cachedSuites;
    }
    const suites = await fetchJson(TEST_SUITES_URL, signal);
    if (!Array.isArray(suites) || suites.length === 0) {
        throw new Error(`${TEST_SUITES_URL} 必须包含非空测试集数组。`);
    }
    const ids = new Set();
    for (const suite of suites) {
        if (!isPlainObject(suite) || !(caseRunners.has(suite.id) || suite.id === BENCHMARK_ID) || ids.has(suite.id)) {
            throw new Error(`${TEST_SUITES_URL} 中的测试集编号无效或重复：${suite?.id}`);
        }
        const validFile = suite.id === BENCHMARK_ID ? suite.file === null
            : typeof suite.file === "string" && /^[^/\\]+\.json$/u.test(suite.file);
        if (!validFile || typeof suite.includeInAll !== "boolean" || typeof suite.title !== "string" || !suite.title.trim()) {
            throw new Error(`${TEST_SUITES_URL} 中测试集 ${suite.id} 的标题、文件名或 includeInAll 无效。`);
        }
        ids.add(suite.id);
    }
    cachedSuites = Object.freeze(suites.map((suite) => Object.freeze(suite)));
    globalThis.WhalgebraTestSuites = cachedSuites;
    return cachedSuites;
}

function createAbortError() {
    const error = new Error("测试已取消");
    error.name = "AbortError";
    return error;
}

function throwIfAborted(signal) {
    if (signal?.aborted) {
        throw createAbortError();
    }
}

function getCalcConfigSource(source) {
    if (!isPlainObject(source)) {
        return null;
    }
    const nestedConfig = getNestedCalcConfigSource(source);
    if (nestedConfig) {
        return nestedConfig;
    }
    return source;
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
        if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
            return source[key];
        }
    }
    return undefined;
}

export function parseCalcConfigFromJson(...sources) {
    const config = {...DEFAULT_TEST_CALC_CONFIG};
    for (const source of sources) {
        const configSource = getCalcConfigSource(source);
        if (!configSource) {
            continue;
        }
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

function restoreCalcConfig(win, config) {
    win.CalcConfig.globalCalcAccuracy = config.globalCalcAccuracy;
    win.CalcConfig.outputAccuracy = config.outputAccuracy;
    win.CalcConfig.globalPrintMode = config.globalPrintMode;
}

export function assignCalcConfigFromJson(win, ...sources) {
    const config = parseCalcConfigFromJson(...sources);
    restoreCalcConfig(win, config);
    return config;
}

function createCalcConfigAssigner(win, ...baseSources) {
    return (caseSource) => assignCalcConfigFromJson(win, ...baseSources, caseSource);
}

function waitForUi(signal) {
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
        const done = () => {
            try {
                throwIfAborted(signal);
                resolve();
            } catch (error) {
                reject(error);
            }
        };
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(done);
        } else {
            setTimeout(done, 0);
        }
    });
}

async function yieldToUi(signal, index = 0, interval = 1) {
    if (index % interval === 0) {
        await waitForUi(signal);
        return;
    }
    throwIfAborted(signal);
}

function measureTime(func, signal) {
    throwIfAborted(signal);
    const start = performance.now();
    func();
    throwIfAborted(signal);
    return performance.now() - start;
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

async function fetchJson(url, signal) {
    try {
        const response = await fetch(url, {signal, cache: "no-store"});
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const json = await response.json();
        throwIfAborted(signal);
        return json;
    } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") {
            throw createAbortError();
        }
        throw new Error(`无法读取 ${url}：${error.message}`, {cause: error});
    }
}

async function loadConfiguredSuiteCases(win, suite, signal) {
    const json = await fetchJson(`../cases/${encodeURIComponent(suite.file)}`, signal);
    const cases = Array.isArray(json) ? json : json?.cases;
    if (!Array.isArray(cases) || cases.length === 0) {
        throw new Error(`${suite.file} 必须包含非空用例数组。`);
    }
    for (const [index, item] of cases.entries()) {
        if (!isPlainObject(item) || !Array.isArray(item.description) || typeof item.description[0] !== "string"
            || !(Array.isArray(item.steps) || Object.hasOwn(item, "expected"))) {
            throw new Error(`${suite.file} 第 ${index + 1} 条用例缺少说明、步骤或期望值。`);
        }
    }
    const assignCaseCalcConfig = createCalcConfigAssigner(win, suite, json);
    assignCaseCalcConfig();
    return {cases, assignCaseCalcConfig};
}

function createTestLogger(logger = console) {
    const outputLogger = createLogger(logger);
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

async function runCalcNormalCases(win, cases, signal, logResult, assignCaseCalcConfig = NOOP) {
    let allPass = true;
    for (let i = 0; i < cases.length; i++) {
        throwIfAborted(signal);
        const c = cases[i];
        assignCaseCalcConfig(c);
        const opts = createCalcOptions(win, c);
        const res = await win.WorkerTools.exec(c.coeffs[0], opts);
        throwIfAborted(signal);
        let pass = deepEqual(c.expected, res);

        let idealPass = true;
        if (win.Public && (opts.outputMode ?? "output") === "output") {
            const midRes = await win.WorkerTools.exec(c.coeffs[0], {...opts, outputMode: "mid"});
            throwIfAborted(signal);
            const restored = new win.ComplexNumber(midRes.result, {noiseMag: midRes.noiseMag});
            const idealized = win.Public.idealizationToString(restored, {acc: opts.outputAcc, printMode: opts.printMode});
            idealPass = idealized === res.result;
        }
        pass = pass && idealPass;

        let referencePass = true;
        if (c.referenceExpr) {
            const reference = await win.WorkerTools.exec(c.referenceExpr, opts);
            const echoed = await win.WorkerTools.exec(res.expr, opts);
            const [placeholder, syntaxExpr] = win.MathPlus.calc(c.coeffs[0], {
                mode: "syntaxCheck", acc: opts.calcAcc
            });
            throwIfAborted(signal);
            referencePass = reference.result === c.expected.result && echoed.result === c.expected.result
                && placeholder.toString() === "0" && placeholder.acc === opts.calcAcc && syntaxExpr === c.expected.expr;
            pass = pass && referencePass;
        }

        logResult(
            `Case ${i + 1}: ${c.description[0]}`,
            pass,
            c.coeffs,
            c.expected,
            res,
            {MidResultCheck: idealPass, ReferenceCheck: referencePass}
        );
        allPass = allPass && pass;
        await yieldToUi(signal);
    }
    return allPass;
}

async function runCalcErrorCases(win, cases, signal, logResult, assignCaseCalcConfig = NOOP) {
    return runExpectedCases(cases, signal, logResult, assignCaseCalcConfig, {
        win,
        run: async (c) => {
            const opts = createCalcOptions(win, c);
            try {
                return await win.WorkerTools.exec(c.coeffs[0], opts);
            } catch (error) {
                return {error: error.message};
            }
        },
        title: (c, i) => `Case ${i + 1}: ${c.description[0]}`,
        input: (c) => c.coeffs
    });
}

async function runExpectedCases(cases, signal, logResult, assignCaseCalcConfig = NOOP, {win, run, title, input}) {
    let allPass = true;
    for (let i = 0; i < cases.length; i++) {
        throwIfAborted(signal);
        const c = cases[i];
        assignCaseCalcConfig(c);
        const stepResult = c.steps ? runCaseSteps(win, c, deepEqual) : null;
        const actual = stepResult ?? await run(c, i);
        throwIfAborted(signal);
        const pass = stepResult ? stepResult.pass : deepEqual(c.expected, actual);
        allPass = allPass && pass;
        logResult(title(c, i), pass, c.steps ?? input(c, i), c.expected ?? stepResult?.checks.map((check) => check.expected), actual);
        await yieldToUi(signal);
    }
    return allPass;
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

async function runPerformanceBenchmark(win, signal, logger) {
    const outputLogger = createLogger(logger);
    outputLogger.info("--- 性能基准测试 ---");

    for (const item of createPerformanceBenchmarks(win)) {
        let totalTime = 0;

        for (let i = 0; i < BENCHMARK_LOOP_COUNT; i++) {
            await yieldToUi(signal, i, BENCHMARK_YIELD_INTERVAL);
            totalTime += measureTime(item.run, signal);
        }

        throwIfAborted(signal);
        outputLogger.log(`${item.name}:`, {
            LoopCount: BENCHMARK_LOOP_COUNT,
            Input: item.args.map((arg) => arg.toString()),
            Actual: item.run().toString(),
            Time: `平均一次计算耗时：${(totalTime / BENCHMARK_LOOP_COUNT).toFixed(3)}ms`
        });
        await yieldToUi(signal);
    }
}

function resolveMathPlusCaseValue(win, value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return value;
    }
    if (Object.prototype.hasOwnProperty.call(value, "expr")) {
        return win.MathPlus.calc(value.expr)[0];
    }
    if (Object.prototype.hasOwnProperty.call(value, "constant")) {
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

async function runMathPlusFunctionCases(win, cases, signal, logResult, assignCaseCalcConfig = NOOP) {
    const assignNestedCaseCalcConfig = (c) => assignCaseCalcConfig(getNestedCalcConfigSource(c));
    return runExpectedCases(cases, signal, logResult, assignNestedCaseCalcConfig, {
        win,
        run: (c) => {
            try {
                const args = (c.args ?? []).map((value) => resolveMathPlusCaseValue(win, value));
                const raw = win.MathPlus[c.function](...args);
                return serializeMathPlusValue(win, raw);
            } catch (error) {
                return {error: error.message};
            }
        },
        title: (c, i) => `Case ${i + 1}: ${c.function ?? "core"} - ${c.description[0]}`,
        input: (c) => c.args
    });
}

function analysisCases(calculate, input = (c) => c.coeffs) {
    return (win, cases, signal, logResult, assignConfig) => runExpectedCases(cases, signal, logResult, assignConfig, {
        win,
        run: async (c) => {
            try {
                return await calculate(win.WorkerTools, c.coeffs);
            } catch (error) {
                return {error: error.message};
            }
        },
        title: (c, i) => `Case ${i + 1}: ${c.description[0]}`,
        input
    });
}

const BENCHMARK_ID = 9;
const caseRunners = new Map([
    [1, runCalcNormalCases],
    [2, runCalcNormalCases],
    [3, runCalcErrorCases],
    [4, runMathPlusFunctionCases],
    [5, analysisCases((tools, coeffs) => tools.powerFunctionAnalysis(coeffs))],
    [6, analysisCases((tools, [z, n]) => tools.radicalFunctionAnalysis(z, n), (c) => ({z: c.coeffs[0], n: c.coeffs[1]}))],
    [7, analysisCases((tools, coeffs) => tools.valueList(...coeffs))],
    [8, analysisCases((tools, [xs, ys]) => tools.statisticsCalc(xs, ys))]
]);

async function runSuite(suite, {win, signal, logger, logResult}) {
    if (suite.id === BENCHMARK_ID) {
        assignCalcConfigFromJson(win, suite);
        await runPerformanceBenchmark(win, signal, logger);
        return true;
    }
    const {cases, assignCaseCalcConfig} = await loadConfiguredSuiteCases(win, suite, signal);
    const runCases = caseRunners.get(suite.id);
    return runCases(win, cases, signal, logResult, assignCaseCalcConfig);
}

async function runAllIncludedSuites(suites, context) {
    let result = true;
    const runOrder = suites.filter((suite) => suite.includeInAll);
    if (runOrder.length === 0) {
        throw new Error("测试清单中没有参与全部运行的测试集。");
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

export async function test(mode = 0, engineFrame = document.getElementById("logicEngine"), {signal, logger} = {}) {
    const win = engineFrame?.contentWindow;
    if (!win || !win.MathPlus) {
        throw new Error("计算核心尚未加载");
    }
    throwIfAborted(signal);

    const outputLogger = createLogger(logger);
    if (runningEngines.has(win)) {
        throw new Error("此计算核心已有测试正在运行。");
    }
    const originalCalcConfig = captureCalcConfig(win);
    runningEngines.add(win);
    try {
        assignCalcConfigFromJson(win);
        const context = {
            win,
            signal,
            logger: outputLogger,
            logResult: createTestLogger(outputLogger)
        };
        const suites = await loadWhalgebraTestSuites({signal});
        if (mode === 0) {
            return await runAllIncludedSuites(suites, context);
        }
        const suite = suites.find((entry) => entry.id === mode);
        if (!suite) {
            throw new Error(`未知测试集编号：${mode}`);
        }
        return await runSuite(suite, context);
    } finally {
        try {
            restoreCalcConfig(win, originalCalcConfig);
        } finally {
            runningEngines.delete(win);
        }
    }
}
