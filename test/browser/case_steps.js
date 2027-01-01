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
        throw new StepDefinitionError(`Invalid step reference: ${path}`);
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
            throw new StepDefinitionError("Step references require a string path.");
        }
        const parts = path.split(".");
        let owner = Object.hasOwn(scope, parts[0]) ? scope : engine;
        if (!Object.hasOwn(owner, parts[0])) {
            throw new StepDefinitionError(`Unknown step variable: ${parts[0]}`);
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
            throw new StepDefinitionError(`Conflicting step directives: ${directives.join(", ")}`);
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
                throw new StepDefinitionError("$bigint requires an integer string or a safe integer.");
            }
            try {
                return BigInt(literal);
            } catch (cause) {
                throw new StepDefinitionError(`Invalid integer: ${literal}`, {cause});
            }
        }
        if (Object.hasOwn(value, "$number")) {
            if (typeof value.$number !== "number" && (typeof value.$number !== "string" || !value.$number.trim())) {
                throw new StepDefinitionError("$number requires a number or a non-empty numeric string.");
            }
            const number = Number(value.$number);
            if (Number.isNaN(number) && value.$number !== "NaN") {
                throw new StepDefinitionError(`Invalid number: ${value.$number}`);
            }
            return number;
        }
        if (Object.hasOwn(value, "$new") || Object.hasOwn(value, "$call")) {
            const construct = Object.hasOwn(value, "$new");
            const path = construct ? value.$new : value.$call;
            const {owner, target} = locate(path, scope);
            const args = resolve(value.args ?? [], scope);
            if (typeof target !== "function" || !Array.isArray(args)) {
                throw new StepDefinitionError(`Invalid step method or arguments: ${path}`);
            }
            return construct ? new target(...args) : Reflect.apply(target, owner, args);
        }
        if (Object.hasOwn(value, "$get")) {
            const path = value.$get?.path;
            if (typeof path !== "string") {
                throw new StepDefinitionError("$get requires a string path.");
            }
            return path.split(".").reduce((item, key) => readPath(item, key, path), resolve(value.$get.value, scope));
        }
        if (Object.hasOwn(value, "$map")) {
            const definition = value.$map;
            if (!validVariable(definition?.as) || !Object.hasOwn(definition, "value")) {
                throw new StepDefinitionError("$map requires a valid binding and a value.");
            }
            const items = resolve(definition.items, scope);
            if (!Array.isArray(items)) {
                throw new StepDefinitionError("$map items must resolve to an array.");
            }
            const evaluate = (item) => resolve(definition.value, {...scope, [definition.as]: item});
            return Array.from(items, evaluate);
        }
        if (Object.hasOwn(value, "$clone")) {
            return structuredClone(resolve(value.$clone, scope));
        }
        if (Object.hasOwn(value, "$freeze")) {
            const target = resolve(value.$freeze, scope);
            if (!target || typeof target !== "object") {
                throw new StepDefinitionError("Only case inputs can be frozen.");
            }
            // 冻结不可撤销。先检查实部、虚部等直接成员，不能经包装对象冻结共享配置。
            const objects = Object.values(target).filter((item) => item && typeof item === "object");
            objects.push(target);
            const shared = [JSON, ...Object.values(engine)];
            if (objects.some((item) => shared.includes(item))) {
                throw new StepDefinitionError("Cannot freeze a shared object.");
            }
            objects.forEach(Object.freeze);
            return target;
        }
        if (Object.hasOwn(value, "$spy")) {
            const {owner, key, target: original} = locate(value.$spy, scope);
            const descriptor = Object.getOwnPropertyDescriptor(owner, key);
            if (typeof original !== "function" || [Number, objectTools, JSON, Error].includes(owner)) {
                throw new StepDefinitionError(`Cannot observe method: ${value.$spy}`);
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
            if (!Array.isArray(value.$sequence) || value.$sequence.some((entry) =>
                !entry || typeof entry !== "object" || Array.isArray(entry)
                || (Object.hasOwn(entry, "steps") && !Array.isArray(entry.steps))
                || (Object.hasOwn(entry, "result") && Object.hasOwn(entry, "error")))) {
                throw new StepDefinitionError("Invalid $sequence callback definition.");
            }
            let index = 0;
            return (...args) => {
                const entry = value.$sequence[index++];
                if (!entry) {
                    throw new StepDefinitionError("Callback sequence exhausted.");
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
            throw new StepDefinitionError(`Unknown step directive: ${directives[0]}`);
        }
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, scope)]));
    }

    function runSteps(steps, scope) {
        for (const step of steps) {
            if (!step || typeof step !== "object" || Array.isArray(step)) {
                throw new StepDefinitionError("Expected a step object.");
            }
            if (Object.hasOwn(step, "let")) {
                if (!validVariable(step.let) || !Object.hasOwn(step, "value")
                    || Object.hasOwn(step, "actual") || Object.hasOwn(step, "expected")) {
                    throw new StepDefinitionError(`Invalid step variable or definition: ${step.let}`);
                }
                scope[step.let] = resolve(step.value, scope);
                continue;
            }
            if (!Object.hasOwn(step, "actual") || !Object.hasOwn(step, "expected")) {
                throw new StepDefinitionError("Assertions require both actual and expected.");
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
                        throw new StepDefinitionError(`Unknown comparison: ${step.compare}`);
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
            throw new Error("Steps must include an assertion.");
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
            throw new AggregateError(failures, "Could not restore the step environment.");
        }
    }
}
