// 用例描述错误不能被 throws 断言当成预期的计算异常。
class StepDefinitionError extends Error {
}

// 步骤只需要同步计算导出，不应通过 iframe 的全局对象查找浏览器 API。
const CORE_EXPORTS = [
    "TokenConfig", "Public", "CalcConfig", "BigNumber", "ComplexNumber", "MathPlus", "CalcTools",
    "StatisticsTools", "PowerFunctionTools", "RadicalFunctionTools", "FuncValueListTools"
];
const objectTools = Object.freeze({
    hasOwn: Object.hasOwn, is: Object.is, keys: Object.keys, values: Object.values,
    entries: Object.entries, isFrozen: Object.isFrozen
});

export function createStepScope(win) {
    const scope = Object.create(null);
    for (const key of CORE_EXPORTS) {
        if (Object.hasOwn(win, key)) {
            scope[key] = win[key];
        }
    }
    return Object.freeze(scope);
}

function readPath(owner, key, path) {
    if (!key || key.startsWith("__") || key === "constructor" || key === "prototype"
        || owner == null || !(key in Object(owner))) {
        throw new StepDefinitionError(`步骤引用不存在或无效：${path}`);
    }
    return owner[key];
}

function validVariable(name) {
    return typeof name === "string" && name.trim() && !name.includes(".")
        && !name.startsWith("__") && name !== "constructor" && name !== "prototype";
}

// 底层数值用例使用 JSON 描述构造、调用和断言，浏览器与 Node 共用同一执行器。
export function runCaseSteps(engine, c, deepEqual) {
    const bindings = Object.assign(Object.create(null), {Number, Object: objectTools, JSON, Error});
    const cleanups = [];
    const checks = [];

    function locate(path, scope) {
        if (typeof path !== "string") {
            throw new StepDefinitionError("步骤引用必须是字符串路径");
        }
        const parts = path.split(".");
        let owner = Object.hasOwn(scope, parts[0]) ? scope : engine;
        if (!Object.hasOwn(owner, parts[0])) {
            throw new StepDefinitionError(`未知步骤变量：${parts[0]}`);
        }
        for (const part of parts.slice(0, -1)) {
            owner = readPath(owner, part, path);
        }
        const key = parts.at(-1);
        return {owner, key, target: readPath(owner, key, path)};
    }

    function resolve(value, scope = bindings) {
        if (Array.isArray(value)) {
            return value.map((item) => resolve(item, scope));
        }
        if (!value || typeof value !== "object") {
            return value;
        }
        const directives = Object.keys(value).filter((key) => key.startsWith("$"));
        if (directives.length > 1) {
            throw new StepDefinitionError(`同一对象不能混用步骤指令：${directives.join("、")}`);
        }
        if (Object.hasOwn(value, "$ref")) {
            return locate(value.$ref, scope).target;
        }
        if (Object.hasOwn(value, "$bigint")) {
            const literal = value.$bigint;
            if (Number.isSafeInteger(literal)) {
                return BigInt(literal);
            }
            if (typeof literal !== "string" || !literal.trim()) {
                throw new StepDefinitionError("$bigint 需要整数字符串或安全整数");
            }
            try {
                return BigInt(literal);
            } catch (cause) {
                throw new StepDefinitionError(`无效整数：${literal}`, {cause});
            }
        }
        if (Object.hasOwn(value, "$number")) {
            if (typeof value.$number !== "number" && (typeof value.$number !== "string" || !value.$number.trim())) {
                throw new StepDefinitionError("$number 需要数字或非空数值字符串");
            }
            const number = Number(value.$number);
            if (Number.isNaN(number) && value.$number !== "NaN") {
                throw new StepDefinitionError(`无效数值：${value.$number}`);
            }
            return number;
        }
        if (Object.hasOwn(value, "$new") || Object.hasOwn(value, "$call")) {
            const construct = Object.hasOwn(value, "$new");
            const path = construct ? value.$new : value.$call;
            const {owner, target} = locate(path, scope);
            const args = resolve(value.args ?? [], scope);
            if (typeof target !== "function" || !Array.isArray(args)) {
                throw new StepDefinitionError(`步骤方法或参数无效：${path}`);
            }
            return construct ? new target(...args) : Reflect.apply(target, owner, args);
        }
        if (Object.hasOwn(value, "$get")) {
            const path = value.$get?.path;
            if (typeof path !== "string") {
                throw new StepDefinitionError("$get 必须指定字符串路径");
            }
            return path.split(".").reduce((item, key) => readPath(item, key, path), resolve(value.$get.value, scope));
        }
        if (Object.hasOwn(value, "$map")) {
            const definition = value.$map;
            if (!validVariable(definition?.as) || !Object.hasOwn(definition, "value")) {
                throw new StepDefinitionError("$map 需要有效的 as 和 value");
            }
            const items = resolve(definition.items, scope);
            if (!Array.isArray(items)) {
                throw new StepDefinitionError("$map 的 items 必须解析为数组");
            }
            const evaluate = (item) => resolve(definition.value, {...scope, [definition.as]: item});
            return Array.from(items, evaluate);
        }
        if (Object.hasOwn(value, "$clone")) {
            return structuredClone(resolve(value.$clone, scope));
        }
        if (Object.hasOwn(value, "$freeze")) {
            const target = resolve(value.$freeze, scope);
            if (!target || typeof target !== "object" || target === JSON || Object.values(engine).includes(target)) {
                throw new StepDefinitionError("只能冻结用例中的输入对象");
            }
            // 数值实例只含自身字段；一并冻结实部、虚部以检测输入被改写。
            for (const item of Object.values(target)) {
                if (item && typeof item === "object") {
                    Object.freeze(item);
                }
            }
            return Object.freeze(target);
        }
        if (Object.hasOwn(value, "$spy")) {
            const {owner, key, target: original} = locate(value.$spy, scope);
            const descriptor = Object.getOwnPropertyDescriptor(owner, key);
            if (typeof original !== "function" || [Number, objectTools, JSON, Error].includes(owner)) {
                throw new StepDefinitionError(`无法监听方法：${value.$spy}`);
            }
            const calls = [];
            const spy = function (...args) {
                const record = {args};
                calls.push(record);
                record.result = original.apply(this, args);
                return record.result;
            };
            Object.defineProperty(owner, key, {value: spy, writable: true, configurable: true});
            cleanups.push(() => {
                if (descriptor) {
                    Object.defineProperty(owner, key, descriptor);
                } else {
                    delete owner[key];
                }
            });
            return calls;
        }
        if (Object.hasOwn(value, "$sequence")) {
            let index = 0;
            return (...args) => {
                const entry = value.$sequence[index++];
                if (!entry) {
                    throw new StepDefinitionError("回调调用次数超出用例定义");
                }
                const callbackScope = {...scope, args};
                runSteps(entry.steps ?? [], callbackScope);
                if (Object.hasOwn(entry, "error")) {
                    throw resolve(entry.error, callbackScope);
                }
                return resolve(entry.result, callbackScope);
            };
        }
        if (directives.length) {
            throw new StepDefinitionError(`未知步骤指令：${directives[0]}`);
        }
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, scope)]));
    }

    function runSteps(steps, scope) {
        for (const step of steps) {
            if (Object.hasOwn(step, "let")) {
                if (!validVariable(step.let) || !Object.hasOwn(step, "value")
                    || Object.hasOwn(step, "actual") || Object.hasOwn(step, "expected")) {
                    throw new StepDefinitionError(`步骤变量名称或定义无效：${step.let}`);
                }
                scope[step.let] = resolve(step.value, scope);
                continue;
            }
            if (!Object.hasOwn(step, "actual") || !Object.hasOwn(step, "expected")) {
                throw new StepDefinitionError("断言必须同时提供 actual 和 expected");
            }
            const expected = resolve(step.expected, scope);
            let actual;
            let pass;
            if (step.compare === "throws") {
                try {
                    resolve(step.actual, scope);
                    pass = false;
                } catch (error) {
                    if (error instanceof StepDefinitionError) {
                        throw error;
                    }
                    const message = error?.message ?? String(error);
                    actual = {name: error?.name, message};
                    pass = typeof expected === "string" ? message.includes(expected) : error === expected;
                }
            } else {
                actual = resolve(step.actual, scope);
                switch (step.compare ?? "equal") {
                    case "equal":
                        pass = deepEqual(actual, expected);
                        break;
                    case "same":
                        pass = actual === expected;
                        break;
                    case "notEqual":
                        pass = !deepEqual(actual, expected);
                        break;
                    case "gte":
                        pass = actual >= expected;
                        break;
                    case "lte":
                        pass = actual <= expected;
                        break;
                    default:
                        throw new StepDefinitionError(`未知断言类型：${step.compare}`);
                }
            }
            checks.push({label: step.label, compare: step.compare ?? "equal", pass, expected, actual});
        }
    }

    try {
        if (c.readonlyConfig) {
            // 先触发常量惰性初始化，再临时禁止写入配置；结束后恢复描述符，供后续用例使用。
            const config = engine.CalcConfig;
            void config.constants;
            for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(config))) {
                if (descriptor.writable && descriptor.configurable) {
                    Object.defineProperty(config, key, {...descriptor, writable: false});
                    cleanups.push(() => Object.defineProperty(config, key, descriptor));
                }
            }
        }
        runSteps(c.steps, bindings);
        if (checks.length === 0) {
            throw new Error("步骤用例必须包含断言");
        }
        return {pass: checks.every((check) => check.pass), checks};
    } catch (error) {
        return {pass: false, checks, error: error?.message ?? String(error)};
    } finally {
        const failures = [];
        for (const cleanup of cleanups.reverse()) {
            try {
                cleanup();
            } catch (error) {
                failures.push(error);
            }
        }
        if (failures.length) {
            throw new AggregateError(failures, "恢复步骤用例现场失败");
        }
    }
}
