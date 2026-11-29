import assert from "node:assert/strict";
import test from "node:test";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

test("精确的近重根二次方程保留非零判别式的符号", async () => {
    const {MathPlus, PowerFunctionTools} = await createCalcCoreWindow();

    for (const acc of [36, 220]) {
        const exponent = acc - 2;
        const distance = `1E-${exponent / 2}`;
        for (const direction of ["-", "+"]) {
            const coeffs = ["1", "-2", `1${direction}1E-${exponent}`]
                .map((expr) => MathPlus.calc(expr, {acc})[0]);
            const roots = PowerFunctionTools._solveQuadratic(coeffs);
            if (direction === "-") {
                assert.equal(roots.length, 2);
                assert.ok(roots.every((root) => root.onlyReal));
                assert.equal(roots[0].re.toString(), MathPlus.calc(`1-${distance}`, {acc})[0].toString());
                assert.equal(roots[1].re.toString(), MathPlus.calc(`1+${distance}`, {acc})[0].toString());
            } else {
                assert.equal(roots.length, 3);
                assert.equal(roots[2], null);
                for (const root of roots.slice(0, 2)) {
                    assert.equal(root.re.toString(), "1");
                    assert.equal(MathPlus.abs(root.im).toString(), distance);
                }
            }
        }
    }
});

test("接近对称的四次多项式开方舍入时保留四个纯实根", async () => {
    const {BigNumber, CalcConfig, PowerFunctionTools} = await createCalcCoreWindow();
    CalcConfig.globalCalcAccuracy = 20;
    // (x²-4)(x²-10⁻¹³x-16) 的四个根均为实数。
    const coeffs = ["1", "-1E-13", "-20", "4E-13", "64"].map((value) => new BigNumber(value));
    const roots = PowerFunctionTools._solveQuartic(coeffs);

    assert.ok(roots.every((root) => root.onlyReal));
    assert.deepEqual(Array.from(roots, (root) => root.re.toString({acc: 12})), ["4", "-4", "2", "-2"]);
});
