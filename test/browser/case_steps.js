// 底层数值用例使用 JSON 描述构造、调用和断言，浏览器与 Node 共用同一执行器。
export function runCaseSteps(win, c, deepEqual) {
    const bindings = Object.assign(Object.create(null), {Number, Object, JSON, Error});
    const cleanups = [];
    const checks = [];

    function locate(path, scope) {
        const parts = path.split(".");
        let owner = Object.hasOwn(scope, parts[0]) ? scope : win;
        for (const part of parts.slice(0, -1)) {
            owner = owner[part];
        }
        return {owner, key: parts.at(-1)};
    }

    function resolve(value, scope = bindings) {
        if (Array.isArray(value)) {
            return value.map((item) => resolve(item, scope));
        }
        if (!value || typeof value !== "object") {
            return value;
        }
        if (Object.hasOwn(value, "$ref")) {
            const {owner, key} = locate(value.$ref, scope);
            return owner[key];
        }
        if (Object.hasOwn(value, "$bigint")) {
            return BigInt(value.$bigint);
        }
        if (Object.hasOwn(value, "$number")) {
            return Number(value.$number);
        }
        if (Object.hasOwn(value, "$new")) {
            const {owner, key} = locate(value.$new, scope);
            return new owner[key](...resolve(value.args ?? [], scope));
        }
        if (Object.hasOwn(value, "$call")) {
            const {owner, key} = locate(value.$call, scope);
            return owner[key](...resolve(value.args ?? [], scope));
        }
        if (Object.hasOwn(value, "$get")) {
            return value.$get.path.split(".").reduce((item, key) => item[key], resolve(value.$get.value, scope));
        }
        if (Object.hasOwn(value, "$map")) {
            const definition = value.$map;
            const items = resolve(definition.items, scope);
            const evaluate = (item) => resolve(definition.value, {...scope, [definition.as]: item});
            return Array.from(items, evaluate);
        }
        if (Object.hasOwn(value, "$clone")) {
            return structuredClone(resolve(value.$clone, scope));
        }
        if (Object.hasOwn(value, "$freeze")) {
            const target = resolve(value.$freeze, scope);
            // 数值实例只含自身字段；一并冻结实部、虚部以检测输入被改写。
            for (const item of Object.values(target)) {
                if (item && typeof item === "object") {
                    Object.freeze(item);
                }
            }
            return Object.freeze(target);
        }
        if (Object.hasOwn(value, "$spy")) {
            const {owner, key} = locate(value.$spy, scope);
            const original = owner[key];
            const ownMethod = Object.hasOwn(owner, key);
            if (typeof original !== "function") {
                throw new Error(`无法监听方法：${value.$spy}`);
            }
            const calls = [];
            owner[key] = function (...args) {
                const record = {args};
                calls.push(record);
                record.result = original.apply(this, args);
                return record.result;
            };
            cleanups.push(() => {
                if (ownMethod) {
                    owner[key] = original;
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
                    throw new Error("回调调用次数超出用例定义");
                }
                const callbackScope = {...scope, args};
                runSteps(entry.steps ?? [], callbackScope);
                if (Object.hasOwn(entry, "error")) {
                    throw resolve(entry.error, callbackScope);
                }
                return resolve(entry.result, callbackScope);
            };
        }
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, scope)]));
    }

    function runSteps(steps, scope) {
        for (const step of steps) {
            if (step.let) {
                if (!Object.hasOwn(step, "value")) {
                    throw new Error(`步骤变量缺少 value：${step.let}`);
                }
                scope[step.let] = resolve(step.value, scope);
                continue;
            }
            if (!Object.hasOwn(step, "actual") || !Object.hasOwn(step, "expected")) {
                throw new Error("断言必须同时提供 actual 和 expected");
            }
            const expected = resolve(step.expected, scope);
            let actual;
            let pass;
            if (step.compare === "throws") {
                try {
                    resolve(step.actual, scope);
                    pass = false;
                } catch (error) {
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
                        throw new Error(`未知断言类型：${step.compare}`);
                }
            }
            checks.push({label: step.label, compare: step.compare ?? "equal", pass, expected, actual});
        }
    }

    try {
        if (c.readonlyConfig) {
            // 先触发常量惰性初始化，再临时禁止写入配置；结束后恢复描述符，供后续用例使用。
            void win.CalcConfig.constants;
            for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(win.CalcConfig))) {
                if (descriptor.writable && descriptor.configurable) {
                    Object.defineProperty(win.CalcConfig, key, {...descriptor, writable: false});
                    cleanups.push(() => Object.defineProperty(win.CalcConfig, key, descriptor));
                }
            }
        }
        runSteps(c.steps, bindings);
        if (checks.length === 0) {
            throw new Error("步骤用例必须包含断言");
        }
        return {pass: checks.every((check) => check.pass), checks};
    } catch (error) {
        return {pass: false, checks, error: error.message};
    } finally {
        for (const cleanup of cleanups.reverse()) {
            cleanup();
        }
    }
}
