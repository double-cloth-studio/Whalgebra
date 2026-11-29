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
    // x³−1 的假零根在每轮回代中均失败，强制覆盖精度耗尽路径。
    const roots = PowerFunctionTools._solveWithPrecisionCheck([1, 0, 0, -1], coeffs => {
        workAccuracies.push(coeffs[0].acc);
        return [new ComplexNumber(0, {acc: coeffs[0].acc}), null];
    });
    assert.deepEqual(workAccuracies, [36, 72, 144, maxAcc]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][0], /PowerFunctionTools.*residual check still fails.*insufficient precision/u);
    assert.ok(warnings[0][0].includes(`${maxAcc} digits`));
    assert.equal(roots[0].toString(), "0");
    assert.equal(roots[0].acc, 36);
    assert.equal(roots[1], null);
    assert.equal(CalcConfig.globalCalcAccuracy, 36);

    // 首轮成功和到达上限后成功均不应产生警告。
    warnings.length = 0;
    for (const successAcc of [36, maxAcc]) {
        const attempts = [];
        PowerFunctionTools._solveWithPrecisionCheck([1, 0, 0, -1], coeffs => {
            const acc = coeffs[0].acc;
            attempts.push(acc);
            return [new ComplexNumber(acc >= successAcc ? 1 : 0, {acc})];
        });
        assert.equal(attempts.at(-1), successAcc);
        assert.equal(warnings.length, 0);
    }
});
