import assert from "node:assert/strict";
import test from "node:test";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

test("Large-angle warnings account for the input precision and phase noise", async () => {
    const core = await createCalcCoreWindow();
    const {BigNumber, MathPlus} = core;
    const warnings = [];
    core.console = {...console, warn: message => warnings.push(message)};

    // 数值期望由共用用例验证，这里只检查计算核心发出的警告。
    MathPlus.sin(new BigNumber("1E220", {acc: 36}));
    MathPlus.cos(new BigNumber("-1E220", {acc: 36}));
    MathPlus.sin(new BigNumber("1E403", {acc: 36}));
    MathPlus.cos(new BigNumber("1E219", {acc: 220}));
    assert.deepEqual(warnings, []);

    for (const [fn, angle] of [
        ["sin", new BigNumber("1E220", {acc: 220})],
        ["sin", new BigNumber("1E404", {acc: 36})],
        ["sin", new BigNumber("-1E220", {acc: 36, noiseMag: -10})],
        ["sin", new BigNumber("1E439", {acc: 1})],
        // 靠近正弦或余弦零点时，归约误差会影响更多有效位。
        ["cos", new BigNumber("9E402", {acc: 36})],
        ["sin", new BigNumber("1.8E403", {acc: 36})]
    ]) {
        MathPlus[fn](angle);
        assert.equal(warnings.length, 1, `${fn}(${angle.toString()}) at ${angle.acc} digits`);
        assert.match(warnings.pop(), /MathPlus.*loss of precision.*trigonometric/u);
    }

    assert.throws(() => MathPlus.cos("-1E440"), /too large/u);
    assert.deepEqual(warnings, []);
});
