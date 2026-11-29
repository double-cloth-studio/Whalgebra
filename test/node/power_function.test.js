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

test("量级悬殊的三四次方程保留所有非零根，并通过回代与韦达乘积检查", async () => {
    const {ComplexNumber, CalcConfig, MathPlus, PowerFunctionTools} = await createCalcCoreWindow();
    const examples = [
        {coeffs: [1, "-1E12", 0, 1], solve: "_solveCubic", count: 3, small: "1E-6"},
        {coeffs: [1, 0, "-1E18", 0, 1], solve: "_solveQuartic", count: 4, small: "1E-9"}
    ];
    for (const acc of [36, 220]) {
        CalcConfig.setAccuracy(acc, 12);
        for (const {coeffs, solve, count, small} of examples) {
            const inputs = coeffs.map((value) => new ComplexNumber(value));
            const originalInputs = inputs.map((value) => value.re.toString());
            assert.equal(PowerFunctionTools._getPowerFunctionValue(inputs, 0).re.toString(), "1");
            const roots = PowerFunctionTools[solve](inputs);
            assert.equal(roots.length, count);
            assert.ok(roots.every((root) => root.onlyReal && !root.re.isZero()));
            const smallRoots = roots.filter((root) => MathPlus.minus(MathPlus.abs(root), 1).re.isNegative());
            assert.equal(smallRoots.length, 2);
            assert.ok(smallRoots.some((root) => root.re.isPositive()));
            assert.ok(smallRoots.some((root) => root.re.isNegative()));
            for (const root of smallRoots) {
                const relativeError = MathPlus.abs(MathPlus.minus(MathPlus.divide(MathPlus.abs(root), small), 1)).re;
                assert.ok(relativeError.isZero() || MathPlus.minus(relativeError, "1E-17").re.isNegative());
                const residual = MathPlus.abs(PowerFunctionTools._getPowerFunctionValue(inputs, root)).re;
                assert.ok(residual.isZero() || MathPlus.minus(residual, "1E-24").re.isNegative());
            }
            let product = new ComplexNumber(1);
            for (const root of roots) {
                product = MathPlus.times(product, root);
            }
            const productError = MathPlus.abs(MathPlus.minus(product, count === 3 ? -1 : 1)).re;
            assert.ok(productError.isZero() || MathPlus.minus(productError, "1E-24").re.isNegative());
            assert.equal(CalcConfig.globalCalcAccuracy, acc);
            assert.equal(CalcConfig.outputAccuracy, 12);
            assert.deepEqual(inputs.map((value) => value.re.toString()), originalInputs);
        }
    }
});

test("求根使用数值实例精度，全局配置只读时仍能自适应重算", async () => {
    const {ComplexNumber, CalcConfig, PowerFunctionTools} = await createCalcCoreWindow();
    CalcConfig.setAccuracy(20, 12);
    // 先完成常量表的惰性初始化，再禁止求根期间写入任何全局配置。
    void CalcConfig.constants;
    Object.freeze(CalcConfig);
    const examples = [
        {coeffs: [1, "-1E12", 0, 1], type: "Cubic", count: 3},
        {coeffs: [1, 0, "-1E18", 0, 1], type: "Quartic", count: 4}
    ];
    for (const {coeffs, type, count} of examples) {
        const formula = `_solve${type}Formula`;
        const original = PowerFunctionTools[formula];
        const workAccuracies = [];
        PowerFunctionTools[formula] = (inputs) => {
            const workAcc = inputs[0].acc;
            workAccuracies.push(workAcc);
            assert.equal(CalcConfig.globalCalcAccuracy, 20);
            const roots = original(inputs);
            assert.ok(roots.every((root) => root === null || root.acc === workAcc));
            return roots;
        };
        for (const acc of [36, 220]) {
            workAccuracies.length = 0;
            const inputs = coeffs.map((value) => new ComplexNumber(value, {acc}));
            const roots = PowerFunctionTools[`_solve${type}`](inputs);
            assert.equal(roots.length, count);
            assert.ok(roots.every((root) => root.onlyReal && !root.isZero() && root.acc === acc));
            assert.equal(workAccuracies[0], acc);
            if (acc === 36) {
                assert.ok(workAccuracies.some((workAcc) => workAcc > acc));
            }
        }
        PowerFunctionTools[formula] = original;
    }
    assert.equal(CalcConfig.globalCalcAccuracy, 20);
    assert.equal(CalcConfig.outputAccuracy, 12);
});

test("提高求根精度及异常路径均不修改全局配置", async () => {
    const {CalcConfig, PowerFunctionTools} = await createCalcCoreWindow();
    CalcConfig.setAccuracy(36, 12);
    // 冻结配置，既拒绝直接写入私有字段，也拒绝通过 setter 临时修改。
    Object.freeze(CalcConfig);
    const failure = new Error("模拟高精度求根失败");
    let calls = 0;
    assert.throws(() => PowerFunctionTools._solveWithPrecisionCheck([1, 0, 0, 1], (coeffs) => {
        calls++;
        assert.equal(CalcConfig.globalCalcAccuracy, 36);
        assert.equal(CalcConfig.outputAccuracy, 12);
        assert.ok(coeffs.every((value) => value.acc === (calls === 1 ? 36 : 72)));
        if (calls > 1) {
            throw failure;
        }
        return [0];
    }), (error) => error === failure);
    assert.equal(calls, 2);
    assert.equal(CalcConfig.globalCalcAccuracy, 36);
    assert.equal(CalcConfig.outputAccuracy, 12);
});
