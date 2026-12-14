import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

test("All operators compile from frozen token metadata and use registered operand checks", async () => {
    const {MathPlus, Public, TokenConfig} = await createCalcCoreWindow();
    const internal = {A: "|2|", N: "-2", "&": "2[x]"};
    for (const token of TokenConfig.allFunc) {
        const info = Public.getTokenInfo(token);
        assert.ok(Object.isFrozen(info), token);
        assert.equal(typeof MathPlus[info.method], "function", token);
        if (info.check) {
            assert.ok(Object.hasOwn(MathPlus._operandChecks, info.check), token);
        }
        if (info.fallback) {
            assert.ok(Object.hasOwn(MathPlus._operandFallbacks, info.fallback), token);
        }
        if (info.checkLeft || info.fallback) {
            assert.equal(info.parameters, 2, token);
        }
        const inputs = {
            front: info.parameters === 2 ? `${token}(2,3)` : `${token}(2)`,
            middle: `2${token}3`,
            back: `2${token}`
        };
        const {rpn} = MathPlus.compile(internal[token] ?? inputs[info.funcPlace]);
        assert.deepEqual(structuredClone(rpn.at(-1)), {token, method: info.method, parameters: info.parameters}, token);
    }
});

test("多个同级括号与嵌套分母保持编译指令和回显一致", async () => {
    const {MathPlus} = await createCalcCoreWindow();
    const cases = [
        ["(1/2[x])(3[x])", "(1/(2*[x]))*(3*[x])"],
        ["(1/2[x])(3[x])(4[x])", "(1/(2*[x]))*(3*[x])*(4*[x])"],
        ["log(1/2[x],3[x])", "log(1/(2*[x]),3*[x])"],
        ["log(1/2,2[x])", "log(1/2,2*[x])"],
        ["log(2,8/2)(3[x])", "log(2,8/2)*(3*[x])"],
        ["1/2(1/3[x])", "1/(2*(1/(3*[x])))"],
        ["1/2(1/3[x]+1/4[x])", "1/(2*(1/(3*[x])+1/(4*[x])))"],
        ["1/2(1/3[x](1/4[x]))", "1/(2*(1/(3*[x]*(1/(4*[x])))))"],
        ["1/2(1/3[x]", "1/(2*(1/(3*[x])))"],
        ["1/2|1/3[x]", "1/(2*abs(1/(3*[x])))"],
        ["1/2(1/3|[x]", "1/(2*(1/(3*abs([x]))))"],
        ["2)1/2(1/3[x]", "2*1/(2*(1/(3*[x])))"]
    ];
    const instructions = rpn => JSON.stringify(Array.from(rpn, ({operand, method, parameters}) =>
        method ? [method, parameters] : operand));
    for (const [input, reference] of cases) {
        const compiled = MathPlus.compile(input);
        assert.equal(instructions(compiled.rpn), instructions(MathPlus.compile(reference).rpn), input);
        assert.equal(JSON.stringify(compiled.rpn), JSON.stringify(MathPlus.compile(compiled.expr).rpn), input);
    }
});

test("Pratt 编译保留规范化文本和前中后缀运算的指令顺序", async () => {
    const {MathPlus} = await createCalcCoreWindow();
    const cases = [
        ["sin-2^3", "sin(-2)^3", ["2", "N", "sin", "3", "^"]],
        ["sin2!^3", "sin(2)!^3", ["2", "sin", "!", "3", "^"]],
        ["2^-3^4", "2^(-3^4)", ["2", "3", "4", "^", "N", "^"]],
        ["2^(3)^(4)", "2^(3)^(4)", ["2", "3", "4", "^", "^"]],
        ["2^3^4^5", "2^(3^(4^5))", ["2", "3", "4", "5", "^", "^", "^"]],
        ["1/2sin3", "1/(2[cdot]sin(3))", ["1", "2", "3", "sin", "&", "/"]],
        ["log(2,nroot(16,4))", "log(2,nroot(16,4))", ["2", "16", "4", "nroot", "log"]],
        ["2[degree]^2!", "2[degree]^2!", ["2", "[degree]", "2", "!", "^"]],
        ["[gamma]3", "[gamma](3)", ["3", "[gamma]"]],
        ["2[toPolar]-3E-2", "2[toPolar]-3E-2", ["2", "3", "N", "[toPolar]", "2", "N", "E"]],
        ["2)3", "(2)[cdot]3", ["2", "3", "&"]],
        ["|(2|3|)|", "|(2[cdot]|3|)|", ["2", "3", "A", "&", "A"]],
        // 函数的负参数须完整保留在隐式乘法分母内。
        ["1/2sin-2", "1/(2[cdot]sin(-2))", ["1", "2", "2", "N", "sin", "&", "/"]]
    ];
    for (const [input, expr, instructions] of cases) {
        const compiled = MathPlus.compile(input);
        assert.equal(compiled.expr, expr, input);
        assert.deepEqual(Array.from(compiled.rpn, ({operand, token}) => operand ?? token), instructions, input);
    }
});

test("隐式乘法分母的负参数、负指数和绝对值在规范化后保持指令", async () => {
    const {MathPlus} = await createCalcCoreWindow();
    const cases = JSON.parse(await readFile(new URL("../cases/test_mathplus_calc_normal_cases.json", import.meta.url), "utf8"));
    const regressions = cases.filter(c => c.referenceExpr);
    assert.ok(regressions.length > 0, "缺少隐式乘法分母回归用例");
    for (const c of regressions) {
        const [input] = c.coeffs;
        const compiled = MathPlus.compile(input);
        assert.equal(JSON.stringify(MathPlus.compile(c.expected.expr).rpn), JSON.stringify(compiled.rpn), input);
    }
});

test("绝对值结束前补齐缺失括号，规范化文本保持编译指令", async () => {
    const {MathPlus} = await createCalcCoreWindow();
    const cases = [
        ["|sin(1/2[x]|+1", "|sin(1/(2[cdot][x]))|+1"],
        ["|sin((1/2[x]|+1", "|sin((1/(2[cdot][x])))|+1"],
        ["||sin(1/2[x]|+1|", "||sin(1/(2[cdot][x]))|+1|"],
        ["|log(2,1/2[x]|+1", "|log(2,1/(2[cdot][x]))|+1"],
        ["|f(1/2[x]|+1", "|f(1/(2[cdot][x]))|+1"]
    ];
    for (const [input, expected] of cases) {
        const compiled = MathPlus.compile(input);
        assert.equal(compiled.expr, expected);
        assert.equal(JSON.stringify(compiled.rpn), JSON.stringify(MathPlus.compile(expected).rpn));
    }
});

test("Pratt 编译保留错误名称、位置和不完整表达式的报错顺序", async () => {
    const {MathPlus} = await createCalcCoreWindow();
    const cases = [
        ["sin@", "Illegal input (3)."],
        ["1&2", "Illegal input (1)."],
        ["log2", "A prefix binary function must be followed by a left parenthesis (3)."],
        ["|1)", "Absolute value internal parentheses do not match (2)."],
        ["log(2)", "Missing comma in binary function log."],
        ["log(2,)", "Insufficient parameters for function log."],
        ["log(2,3,4)", "Commas mismatch or incorrect position."],
        ["log(2,(3,4))", "Commas mismatch or incorrect position."],
        ["1+*2", "Insufficient parameters for function +."],
        ["sin!2", "Insufficient parameters for function !."],
        ["*-*", "Insufficient parameters for function N."],
        ["2sinsin,", "Commas mismatch or incorrect position."],
        ["sin1+^+", "The parentheses do not match."],
        ["()", "The final stack should have exactly one value."]
    ];
    for (const [input, message] of cases) {
        assert.throws(() => MathPlus.compile(input), {
            name: "ExpressionSyntaxError",
            message: `[MathPlus] syntax error: ${message}`
        }, input);
    }
});

test("Pratt 编译支持一万层括号、前缀函数和右结合幂", async () => {
    const {MathPlus} = await createCalcCoreWindow();
    const count = 10000;
    const brackets = "|sin" + "(".repeat(count) + "1/2[x]|+1";
    assert.equal(MathPlus.compile(brackets).expr,
        "|sin" + "(".repeat(count) + "1/(2[cdot][x])" + ")".repeat(count) + "|+1");
    const prefixes = MathPlus.compile("sin".repeat(count) + "1");
    assert.equal(prefixes.expr, "sin(".repeat(count) + "1" + ")".repeat(count));
    assert.equal(prefixes.rpn.length, count + 1);
    assert.equal(prefixes.rpn[0].operand, "1");
    const powers = MathPlus.compile("1^".repeat(count) + "1");
    assert.equal(powers.rpn.length, 2 * count + 1);
    assert.equal(powers.rpn[count].operand, "1");
    assert.equal(powers.rpn[count + 1].token, "^");
    for (const suffix of [")".repeat(count), ""]) {
        const denominators = MathPlus.compile("1/2(".repeat(count) + "1" + suffix);
        assert.equal(denominators.expr, "1/(2[cdot](".repeat(count) + "1" + "))".repeat(count));
        assert.equal(denominators.rpn.length, 4 * count + 1);
    }
});
