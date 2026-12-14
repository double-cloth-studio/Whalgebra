import assert from "node:assert/strict";
import test from "node:test";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

test("Polynomial display and export share one fit per degree", async () => {
    const {CalcConfig, StatisticsTools} = await createCalcCoreWindow();
    const calls = [];
    const solve = StatisticsTools._regressionAnalysis;
    StatisticsTools._regressionAnalysis = (...args) => {
        const coefficients = solve(...args);
        calls.push([args[2], coefficients[0].acc]);
        return coefficients;
    };

    for (const [acc, output, workAcc] of [[36, 12, 48], [208, 100, 220], [209, 100, 220], [220, 100, 220]]) {
        CalcConfig.setAccuracy(acc, output);
        for (const includeExportEquation of [false, true]) {
            calls.length = 0;
            // 两列都包含零，排除其他五种模型对求解次数的影响。
            StatisticsTools.statisticsCalc([-1, 0, 1], [1, 0, 1], {includeExportEquation});
            assert.deepEqual(calls, [[1, workAcc], [2, workAcc]]);
        }
    }
});
