import assert from "node:assert/strict";
import test from "node:test";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

test("求根仅在达到精度上限且残差不合格时警告一次", async () => {
    const core = await createCalcCoreWindow();
    const {CalcConfig, ComplexNumber, PowerFunctionTools} = core;
    const warnings = [];
    core.console = {...console, warn: (...args) => warnings.push(args)};
    CalcConfig.setAccuracy(36, 12);
    void CalcConfig.constants;
    Object.freeze(CalcConfig);
    const maxAcc = CalcConfig.MAX_GLOBAL_CALC_ACCURACY;
    const workAccuracies = [];
    const checkRootSet = PowerFunctionTools._checkRootSet;
    let rootSetChecks = 0;
    PowerFunctionTools._checkRootSet = (...args) => {
        rootSetChecks++;
        return checkRootSet(...args);
    };
    // (x−1)³ 的假零根在每轮回代中均失败，强制覆盖精度耗尽路径。
    const roots = PowerFunctionTools._solveWithPrecisionCheck([1, -3, 3, -1], coeffs => {
        workAccuracies.push(coeffs[0].acc);
        return [new ComplexNumber(0, {acc: coeffs[0].acc}), null];
    });
    assert.deepEqual(workAccuracies, [36, maxAcc]);
    assert.equal(rootSetChecks, 0);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][0], /PowerFunctionTools.*residual or root set coefficient check still fails.*insufficient precision/u);
    assert.ok(warnings[0][0].includes(`${maxAcc} digits`));
    assert.equal(roots[0].toString(), "0");
    assert.equal(roots[0].acc, 36);
    assert.equal(roots[1], null);
    assert.equal(CalcConfig.globalCalcAccuracy, 36);

    // 首轮成功和到达上限后成功均不警告。自定义精度在中途升到 36 位时仍按原策略倍增。
    warnings.length = 0;
    for (const expected of [[36], [36, maxAcc], [18, 36, 72, 144, maxAcc], [maxAcc]]) {
        const list = [1, -3, 3, -1].map(value => new ComplexNumber(value, {acc: expected[0]}));
        const successAcc = expected.at(-1);
        const attempts = [];
        rootSetChecks = 0;
        PowerFunctionTools._solveWithPrecisionCheck(list, coeffs => {
            const acc = coeffs[0].acc;
            attempts.push(acc);
            return [new ComplexNumber(acc >= successAcc ? 1 : 0, {acc})];
        });
        assert.deepEqual(attempts, expected);
        assert.equal(rootSetChecks, 1);
        assert.equal(warnings.length, 0);
    }
});

test("逐根残差通过但整组根校验失败时仍升精并在上限警告", async () => {
    const core = await createCalcCoreWindow();
    const {CalcConfig, ComplexNumber, PowerFunctionTools} = core;
    const warnings = [];
    core.console = {...console, warn: (...args) => warnings.push(args)};
    CalcConfig.setAccuracy(36, 12);
    void CalcConfig.constants;
    Object.freeze(CalcConfig);
    const attempts = [];
    // x³−x 的零根回代恒为零，但重复返回它无法重构整个多项式。
    const roots = PowerFunctionTools._solveWithPrecisionCheck([1, 0, -1, 0], coeffs => {
        const acc = coeffs[0].acc;
        attempts.push(acc);
        return [new ComplexNumber(0, {acc}), new ComplexNumber(0, {acc})];
    });
    assert.deepEqual(attempts, [36, CalcConfig.MAX_GLOBAL_CALC_ACCURACY]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][0], /root set coefficient check still fails.*insufficient precision/u);
    assert.deepEqual(Array.from(roots, root => root.toString()), ["0", "0"]);
    assert.equal(CalcConfig.globalCalcAccuracy, 36);
});
