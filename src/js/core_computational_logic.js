/** 初始化并导出高精度计算、分析和数据处理工具。 */
(function () {
    "use strict";

    /** @typedef {{p: bigint, q: bigint}} ExactRatio */

    /**
     * 使用 BigInt 尾数和十进制指数表示可指定有效位数的实数。
     * 运算按只读值复用实例；实例字段本身未冻结，调用方不应直接修改。
     * 内部表示为 `[power, mantissa]`，即 `mantissa * 10^power`。
     *
     * @class BigNumber
     */
    class BigNumber {
        /**
         * 线性缓存 `10^exp` 的最大指数上限。
         * 512 足以覆盖全局最高计算精度（220）和 Lanczos 最高内部精度（420），
         * 缓存按需扩展，覆盖常用的十进制位移，避免重复构造同一幂值。
         * @private
         */
        static _MAX_POW10_CACHE_EXP = 512;
        /**
         * 线性缓存表：`_pow10Cache[i] === 10n ** BigInt(i)`，长度不超过 `_MAX_POW10_CACHE_EXP + 1`。
         * @private
         */
        static _pow10Cache = [1n];

        /**
         * 二次幂指数缓存上限：`k = 14` 对应 `10^(2^14) = 10^16384`。
         * 缓存按需保存到该项；更高次幂仅在当前调用中计算，不写入此表。
         * @private
         */
        static _MAX_POW10_TWO_POW_K = 14;
        /**
         * 二次幂指数缓存表：`_pow10TwoPowCache[k] === 10n ** (2n ** BigInt(k))`。
         * 即 `[10^1, 10^2, 10^4, 10^8, ...]`。
         * @private
         */
        static _pow10TwoPowCache = [10n];

        // 舍入后保留原分数的绝对值 p/q，符号沿用尾数，不写入序列化元组。
        static _ratio = Symbol('ratio');

        /**
         * 从数值、字符串、同类对象或内部元组创建高精度十进制数。
         *
         * @param {string|number|bigint|BigNumber|Array|object} x - 要转换为高精度十进制数的值。
         *   字符串可使用普通或科学记数法；`number` 会先按其可见十进制值解析；`bigint` 保持整数精度。
         *   `BigNumber` 会按目标精度复制（不支持直接传入 `ComplexNumber`，需显式传入其实部分量 `re`）。
         *   数组/对象应提供内部 `[power, mantissa, acc?]` 信息，其中尾数必须是整数且指数必须安全可表示。
         * @param {{
         *   acc?: number,
         *   pow?: number,
         *   noiseMag?: number
         * }} [options={}] - 构造选项。
         * @param {number} [options.acc] - 结果保留的有效数字位数；应为正整数。省略时优先沿用输入携带的
         *   精度，其余输入采用 `CalcConfig.globalCalcAccuracy`。
         * @param {number} [options.pow=0] - 在解析后的十进制指数上额外增加的安全整数，等价于将输入
         *   整体乘以 `10 ** pow`；它不改变 `acc`，常用于构造科学记数法的中间值。
         * @param {number} [options.noiseMag] - 舍入前的噪声量级上界；省略时沿用输入对象的噪声并计入缩放，
         *   不携带噪声的输入以 `-Infinity` 为基准。
         * @throws {Error} 输入格式、长度、数值范围或指数无效时抛出。
         */
        constructor(x, {acc, pow = 0, noiseMag} = {}) {
            const type = Public.typeOf(x);
            switch (type) {
                case 'array': {
                    const len = x.length;
                    if (![2, 3].includes(len)) {
                        throw new Error('[BigNumber] Input error: Array length must be 2 or 3.');
                    }

                    const arrayAcc = (len === 3 && x[2] > 0) ? x[2] : undefined;
                    const finalAcc = acc ?? arrayAcc ?? CalcConfig.globalCalcAccuracy;
                    const {mantissa, power, noiseMag: finalNoiseMag} =
                        BigNumber._roundAndNormalize(x[1], x[0] + pow, finalAcc, noiseMag ?? -Infinity);

                    if (!Number.isSafeInteger(power)) {
                        throw new Error('[BigNumber] Input error: Power too large or too small');
                    }
                    this.power = power;
                    /** @type {bigint} */
                    this.mantissa = mantissa;
                    this.acc = finalAcc;
                    this.noiseMag = finalNoiseMag;
                    return;
                }

                case 'bignumber':
                case 'object': {
                    if ([x.power, x.mantissa, x.acc].includes(undefined) && type === 'object') {
                        throw new Error('[BigNumber] Unsupported input type or invalid number format.');
                    }

                    const finalAcc = acc ?? x.acc;
                    const baseNoiseMag = noiseMag ?? (x.noiseMag === -Infinity || x.noiseMag === undefined ? -Infinity : x.noiseMag + pow);
                    let realNum;

                    if (x instanceof BigNumber && finalAcc === x.acc) {
                        realNum = {mantissa: x.mantissa, power: x.power + pow, noiseMag: baseNoiseMag};
                    } else {
                        realNum = BigNumber._roundAndNormalize(x.mantissa, x.power + pow, finalAcc, baseNoiseMag);
                    }

                    if (realNum.mantissa !== 0n && !Number.isSafeInteger(realNum.power)) {
                        throw new Error('[BigNumber] Input error: Power too large or too small');
                    }
                    this.power = realNum.mantissa === 0n ? 0 : realNum.power;
                    this.mantissa = realNum.mantissa;
                    this.acc = finalAcc;
                    this.noiseMag = realNum.mantissa === 0n ? -Infinity : realNum.noiseMag;
                    if (x[BigNumber._ratio] && noiseMag === undefined && pow === 0 && finalAcc === x.acc) {
                        this[BigNumber._ratio] = x[BigNumber._ratio];
                    }
                    return;
                }

                case 'bigint': {
                    acc = acc ?? CalcConfig.globalCalcAccuracy;
                    const {
                        mantissa: mantissaFromBigInt,
                        power: powerFromBigInt,
                        noiseMag: noiseFromBigInt
                    } = BigNumber._roundAndNormalize(x, pow, acc, noiseMag ?? -Infinity);

                    if (mantissaFromBigInt !== 0n && !Number.isSafeInteger(powerFromBigInt)) {
                        throw new Error('[BigNumber] Input error: Power too large or too small');
                    }
                    this.power = mantissaFromBigInt === 0n ? 0 : powerFromBigInt;
                    this.mantissa = mantissaFromBigInt;
                    this.acc = acc;
                    this.noiseMag = mantissaFromBigInt === 0n ? -Infinity : noiseFromBigInt;
                    return;
                }

                case 'number': {
                    if (!Number.isFinite(x)) {
                        throw new Error('[BigNumber] Input error: Non-finite numbers (Infinity, NaN) are not supported.');
                    }
                    // 仅安全整数直接走 BigInt 快速路径；超过 2^53 - 1 的浮点整数交给 toExponential() 按十进制解析。
                    if (Number.isSafeInteger(x)) {
                        acc = acc ?? CalcConfig.globalCalcAccuracy;
                        const {
                            mantissa: mantissaFromInt,
                            power: powerFromInt,
                            noiseMag: noiseFromInt
                        } = BigNumber._roundAndNormalize(x, pow, acc, noiseMag ?? -Infinity);

                        if (mantissaFromInt !== 0n && !Number.isSafeInteger(powerFromInt)) {
                            throw new Error('[BigNumber] Input error: Power too large or too small');
                        }
                        this.power = mantissaFromInt === 0n ? 0 : powerFromInt;
                        this.mantissa = mantissaFromInt;
                        this.acc = acc;
                        this.noiseMag = mantissaFromInt === 0n ? -Infinity : noiseFromInt;
                        return;
                    }
                    x = x.toExponential();
                    break;
                }

                case 'string':
                    if (x.length > CalcConfig.MAX_INPUT_STRING_LENGTH) {
                        throw new Error(`[BigNumber] Input string length exceeds maximum allowed length of ${CalcConfig.MAX_INPUT_STRING_LENGTH}.`);
                    }
                    break;

                default:
                    throw new Error('[BigNumber] Unsupported input type or invalid number format.');
            }
            acc = acc ?? CalcConfig.globalCalcAccuracy;

            let mantissaStr = x.replace(/[\s_]/g, '').toLowerCase();

            if (mantissaStr.includes('e')) {
                const parts = mantissaStr.split('e');
                if (parts.length !== 2 || !/^[+-]?\d+$/.test(parts[1])) {
                    throw new Error('[BigNumber] Unsupported input type or invalid number format.');
                }
                const exponent = Number(parts[1]);
                if (!Number.isFinite(exponent)) {
                    throw new Error('[BigNumber] Input error: Exponent is too large and results in Infinity.');
                }
                pow += exponent;
                mantissaStr = parts[0];
            }

            if (BigNumber._isInvalidNumericString(mantissaStr)) {
                throw new Error('[BigNumber] Unsupported input type or invalid number format.');
            }

            const [rawPower, rawMantissa] = BigNumber._parseNumericString(mantissaStr);

            const {
                mantissa: finalMantissa,
                power: middlePower,
                noiseMag: finalNoiseMag
            } = BigNumber._roundAndNormalize(rawMantissa, rawPower + pow, acc, noiseMag ?? -Infinity);

            // 指数低于下限时，还要计入尾数位数才能判断数量级是否下溢。
            if (finalMantissa === 0n || (middlePower < CalcConfig.MIN_INPUT_EXPONENT &&
                middlePower + BigNumber.decimalLengthBigInt(finalMantissa) - 1 < CalcConfig.MIN_INPUT_EXPONENT)) {
                this.power = 0;
                this.mantissa = 0n;
                this.acc = acc;
                this.noiseMag = -Infinity;
                return;
            } else if (middlePower > CalcConfig.MAX_INPUT_EXPONENT) { // 过大的指数按溢出处理。
                throw new Error('[BigNumber] Range error: Input number too large.');
            }

            this.power = middlePower;
            this.mantissa = finalMantissa;
            this.acc = acc;
            this.noiseMag = finalNoiseMag;
        }

        /**
         * 自定义 `Object.prototype.toString.call()` 的返回值。
         * 这使得 `Public.typeOf` 对 `BigNumber` 实例返回 `bignumber`。
         *
         * @readonly
         * @type {string}
         */
        get [Symbol.toStringTag]() {
            return 'BigNumber';
        }

        /**
         * 将有限位近似常量转为实数，并保留存储末位引入的噪声。
         * @param {[number, bigint] | [number, bigint, number]} tuple - 常量的内部元组。
         * @param {number} [acc] - 目标有效位数。
         * @returns {BigNumber}
         */
        static approximateConstant(tuple, acc) {
            return new BigNumber(tuple, {acc, noiseMag: tuple[0] - 1});
        }

        /**
         * 获取 `10` 的指定非负整数次幂。
         * 缓存上限内按需扩展十次幂表，超出上限时使用原生 BigInt 幂运算。
         *
         * @param {number} exp - 十进制幂指数。
         * @returns {bigint} 精确的 `10n ** BigInt(exp)`。
         * @throws {Error} 指数不是非负整数时抛出。
         */
        static pow10(exp) {
            if (!Number.isInteger(exp) || exp < 0) {
                throw new Error('[BigNumber] Input error: exponent for pow10 must be a non-negative integer.');
            }

            if (exp > BigNumber._MAX_POW10_CACHE_EXP) {
                return 10n ** BigInt(exp);
            }

            const cache = BigNumber._pow10Cache;

            // 按需扩展缓存，避免重复计算十的幂。
            while (cache.length <= exp) {
                cache.push(cache[cache.length - 1] * 10n);
            }

            return cache[exp];
        }

        /**
         * 计算数值绝对值的十进制数量级。
         *
         * @param {BigNumber|null|undefined} bn - 待检查的实数。
         * @returns {number} `floor(log10(|bn|))`；零值或空值返回 `-Infinity`。
         */
        static getMag(bn) {
            if (!bn || bn.isZero()) {
                return -Infinity;
            }
            return bn.power + BigNumber.decimalLengthBigInt(bn.mantissa) - 1;
        }

        /**
         * 计算一个 BigInt 的十进制位数。
         * 利用 `10^(2^k)` 倍增定位上界，再按二进制位从高到低整除缩减，
         * 无需构造任何中间的 `10^mid`，内存占用严格有界。
         *
         * @param {bigint} n - 待统计位数的整数；负值先取绝对值。
         * @returns {number} 十进制数字位数；`0n` 计为一位。
         */
        static decimalLengthBigInt(n) {
            if (n < 0n) {
                n = -n;
            }
            if (n < 10n) {
                return 1;
            }

            const cache = BigNumber._pow10TwoPowCache;
            const maxK = BigNumber._MAX_POW10_TWO_POW_K;

            // 超过常驻上限时，把临时平方结果放进局部变量，函数返回后立即释放。
            let extraPows = null;
            /**
             * 获取 10^(2^k) 的 BigInt 实例，优先读取常驻缓存，超出部分查阅局部临时缓存。
             * @param {number} k - 阶数索引。
             * @returns {bigint} 对应的 10^(2^k) 幂次。
             */
            const getPow = (k) => {
                if (k < cache.length) {
                    return cache[k];
                }
                return extraPows[k - maxK - 1];
            };

            // 1. 倍增找到最小 k，使 n < 10^(2^k)
            let k = 0;
            while (true) {
                let p;
                if (k < cache.length) {
                    p = cache[k];
                } else if (k <= maxK) {
                    const prev = cache[k - 1];
                    p = prev * prev;
                    cache.push(p);
                } else {
                    if (extraPows === null) {
                        extraPows = [];
                    }
                    const prev = getPow(k - 1);
                    p = prev * prev;
                    extraPows.push(p);
                }

                if (n < p) {
                    break;
                }
                k++;
            }

            // 2. 从高位向低位逐次折半逼近精确位数
            let len = 1;
            for (let j = k - 1; j >= 0; j--) {
                const p = getPow(j);
                if (n >= p) {
                    n /= p;
                    len += 2 ** j;
                }
            }

            return len;
        }

        /**
         * 检查一个字符串是否是无效的数字格式。
         *
         * @private
         * @param {string} input - 待验证的完整数值字面量；允许符号、小数和科学记数法，但不接受
         *   前后空白、单位、复数部分或仅含指数标记的不完整形式。
         * @returns {boolean} 如果字符串不是有效的数字格式，则返回 true，否则返回 false。
         */
        static _isInvalidNumericString(input) {
            // 此正则表达式匹配一个可选的[+/-]符号，后跟数字。
            // 它可以正确处理像 ".1" 和 "1." 这样的格式。
            const regex = /^([-+])?((\d+(\.\d*)?)|(\.\d+))$/;
            return ['', '.', '+', '-'].includes(input) || !regex.test(input);
        }

        /**
         * 将尾数舍入（银行家舍入）到指定精度，并通过调整指数来进行规范化。
         * 此函数使用高效的 BigInt 算术运算来处理大数。
         *
         * @private
         * @param {bigint|number} mantissa - 带符号整数尾数；`number` 仅用于能无损转为 BigInt 的整数，
         *   零值会规范化为统一的零表示。
         * @param {number} power - 与尾数配套的十进制安全整数指数；舍入移除的位数会补偿到该指数。
         * @param {number} acc - 舍入后最多保留的正整数有效位数；半舍情形按当前整数规则进位，
         *   末尾十进制零随后继续并入 `power`。
         * @param {number} [prevNoiseMag=-Infinity] - 舍入前已有的噪声量级上界。
         * @returns {{mantissa:bigint,power:number,noiseMag:number}} 规范化结果；`mantissa` 是舍入到 `acc` 位并移除
         *   十进制尾随零后的带符号整数，`power` 是补偿舍入位数和尾随零后对应的十进制指数，`noiseMag` 是更新后的噪声上界。
         *   输入尾数为零时返回统一的 `{mantissa:0n,power:0,noiseMag:-Infinity}`。
         */
        static _roundAndNormalize(mantissa, power, acc, prevNoiseMag = -Infinity) {
            if (typeof mantissa === 'number') {
                mantissa = BigInt(mantissa);
            }

            if (mantissa === 0n) {
                return {mantissa: 0n, power: 0, noiseMag: -Infinity};
            }

            const sign = mantissa < 0n ? -1n : 1n;
            let absMantissa = sign < 0n ? -mantissa : mantissa;
            let finalPower = power;
            let noiseMag = prevNoiseMag ?? -Infinity;

            // 构造精度阈值：10^acc
            // 当 absMantissa 大于该值时，说明尾数很可能超过目标有效位数，需要进一步计算实际位数
            const threshold = BigNumber.pow10(acc);

            if (absMantissa > threshold) {
                const mantissaLength = BigNumber.decimalLengthBigInt(absMantissa);
                const digitsToShift = mantissaLength - acc;

                if (digitsToShift > 0) {
                    const divisor = BigNumber.pow10(digitsToShift);

                    // 截断得到基础部分
                    let roundedMantissa = absMantissa / divisor;

                    // 获取被舍弃的余数部分
                    const remainder = absMantissa % divisor;

                    // 计算阈值：除数的一半
                    const halfDivisor = divisor / 2n;

                    if (remainder > halfDivisor) {
                        roundedMantissa++;
                    } else if (remainder === halfDivisor) {
                        // 恰好位于中点时使用向偶数舍入。
                        if ((roundedMantissa & 1n) === 1n) {
                            roundedMantissa++;
                        }
                    }

                    if (remainder !== 0n) {
                        const roundNoise = power + digitsToShift - 1;
                        noiseMag = Math.max(noiseMag, roundNoise);
                    }

                    absMantissa = roundedMantissa;
                    finalPower += digitsToShift;
                }
            }

            if (absMantissa === 0n) {
                return {mantissa: 0n, power: 0, noiseMag: -Infinity};
            }

            // 移除尾数末尾的零并补偿指数，使同一个数尽量只有一种内部表示，便于比较和后续运算。
            // 奇数不可能是 10 的倍数，常规热路径直接跳过取模。
            if ((absMantissa & 1n) === 0n) {
                while (absMantissa % 10n === 0n) {
                    absMantissa /= 10n;
                    finalPower++;
                }
            }

            return {mantissa: absMantissa * sign, power: finalPower, noiseMag};
        }

        /**
         * 解析一个数字字符串，并将其分解为指数和带符号的尾数。
         * 例如，"-123.45" 将被解析为 [-2, -12345n]。
         *
         * 逻辑解释:
         *   1. 找到第一个非零数字 (firstNonZero) 、最后一个非零数字 (lastNonZero) 和小数点 (decimalIndex) 的位置。
         *   2. 从 firstNonZero 到 lastNonZero 提取所有数字（忽略小数点）作为尾数 (mantissaStr)。
         *   3. 计算科学记数法的指数。这表示小数点需要移动多少位才能放到第一个有效数字的后面。
         *      例如 "123.45" 的 scientificExponent 是 2，
         *      而 "0.0123" 的 scientificExponent 是 -2。
         *   4. 最终的 power 是 scientificExponent 减去尾数的小数部分长度。
         *      例如 "123.45", mantissa="12345", scientificExponent=2.
         *      power = 2 - (5 - 1) = -2. 最终表示为 12345 * 10^-2.
         *
         * @private
         * @param {string} numStr - 已通过格式校验的普通或科学记数法字符串；方法提取符号、小数位和
         *   显式指数，返回规范化前的十进制指数与整数尾数，不负责最终精度舍入。
         * @returns {[number, bigint]} 解析后的 `[power, mantissa]`；第 0 项已合并小数位数与科学计数
         *   指数，第 1 项是移除小数点后的带符号整数尾数。此阶段不附加精度，也不删除尾随零。
         */
        static _parseNumericString(numStr) {
            const len = numStr.length;
            if (len === 0) {
                return [0, 0n];
            }

            let isNegative = false;
            let startIndex = 0;
            const firstChar = numStr[0];
            if (firstChar === '-') {
                isNegative = true;
                startIndex = 1;
            } else if (firstChar === '+') {
                startIndex = 1;
            }

            let firstNonZero = -1, lastNonZero = -1, decimalIndex = -1;
            for (let i = startIndex; i < len; i++) {
                const char = numStr[i];
                if (char > '0' && char <= '9') {
                    if (firstNonZero === -1) {
                        firstNonZero = i;
                    }
                    lastNonZero = i;
                } else if (char === '.') {
                    decimalIndex = i;
                }
            }

            if (firstNonZero === -1) {
                return [0, 0n];
            }

            // 通过提取第一个和最后一个非零数字之间的所有数字（并移除小数点）来构建尾数。
            const mantissaStr = (decimalIndex > firstNonZero && decimalIndex < lastNonZero)
                                ? numStr.slice(firstNonZero, decimalIndex) + numStr.slice(decimalIndex + 1, lastNonZero + 1)
                                : numStr.slice(firstNonZero, lastNonZero + 1);

            // 根据小数点相对于有效数字的位置来确定指数。
            const effectiveDecimalIndex = (decimalIndex === -1) ? len : decimalIndex;
            const scientificExponent = (firstNonZero < effectiveDecimalIndex)
                                       ? (effectiveDecimalIndex - firstNonZero - 1)
                                       : (effectiveDecimalIndex - firstNonZero);

            const power = scientificExponent - (mantissaStr.length - 1);

            let mantissa = BigInt(mantissaStr);
            if (isNegative) {
                mantissa = -mantissa;
            }

            return [power, mantissa];
        }

        /**
         * 获取当前 BigNumber 实例的十进制数量级。
         *
         * @returns {number}
         */
        getMag() {
            return BigNumber.getMag(this);
        }

        /**
         * 判断当前 BigNumber 实例的值是否等于零。
         * 该方法通过检查内部的尾数是否为 `0n` 来实现。
         * 在高精度计算中，这是判断数值是否为绝对零的最快方式。
         * @returns {boolean} 如果值为零返回 `true`，否则返回 `false`。
         */
        isZero() {
            return this.mantissa === 0n;
        }

        /**
         * 判断当前 BigNumber 实例的值是否大于零。
         * 注意：此方法仅在值严格大于零时返回 `true`。
         * 如果实例的值为零或负数，将返回 `false`。
         * @returns {boolean} 如果值为正数返回 `true`，否则返回 `false`。
         */
        isPositive() {
            return this.mantissa > 0n;
        }

        /**
         * 判断当前 BigNumber 实例的值是否小于零。
         * 该方法用于检测数值的符号位。
         * 值得注意的是，对于某些科学记数法实现，零通常被视为既非正也非负。
         * @returns {boolean} 如果值为负数返回 `true`，否则返回 `false`。
         */
        isNegative() {
            return this.mantissa < 0n;
        }

        /** 判断是否为整数。原分数可能尚未约分，也可能已在十进制舍入时丢失小数部分。 */
        isInteger() {
            /** @type {ExactRatio|undefined} */
            const ratio = this[BigNumber._ratio];
            return ratio ? ratio.p % ratio.q === 0n : this.power >= 0;
        }

        /**
         * 返回 BigNumber 实例的内部数组表示。
         * 值得注意的是，由于它返回一个数组（一个对象）而非一个原始类型（如 number 或 string），
         * 因此它不会像原生 Number 类型那样在标准的算术运算中触发自动类型转换。
         * 例如，`new BigNumber(2) + new BigNumber(3)` 不会因为此方法而直接得到一个数字结果，
         * 而是会触发默认的对象到字符串的转换行为。
         * @returns {[number, bigint, number]} 当前值的 `[power, mantissa, acc]` 快照；三项分别表示
         *   十进制指数、带符号整数尾数和有效位数。返回新数组，但其中均为原始值，可安全传给新构造器。
         */
        valueOf() {
            return [this.power, this.mantissa, this.acc];
        }

        /**
         * 将 BigNumber 实例转换为十进制字符串。
         *
         * @param {object} [options={}] - 本次转换的格式化选项。
         * @param {number} [options.acc=this.acc] - 希望保留的正整数有效位数；低于当前尾数位数时会舍入。
         * @param {'auto'|'normal'|'scientific'} [options.mode='auto'] - `normal` 输出普通小数，`scientific`
         *   输出科学记数法。`auto` 在舍入后按小数点位置与 `CalcConfig.TO_STRING_AUTOMATIC_SWITCH_LENGTH` 选择。
         * @returns {string} 格式化后的实数字符串。
         * @throws {Error} `acc` 转为数值后不是正整数、`mode` 无效或普通写法超出 `CalcConfig.MAX_TO_STRING_LENGTH` 限制时抛出。
         */
        toString({acc = this.acc, mode = 'auto'} = {}) {
            acc = Number(acc);
            if (!Number.isInteger(acc) || acc <= 0) {
                throw new Error('[BigNumber] Input error: Accuracy for toString must be a positive integer.');
            }

            const {
                mantissa: finalMantissa,
                power: finalPower
            } = BigNumber._roundAndNormalize(this.mantissa, this.power, acc);

            let resultString;
            const isNegative = finalMantissa < 0n;
            const mantissaStr = (isNegative ? -finalMantissa : finalMantissa).toString();
            const mantissaLength = mantissaStr.length;

            if (mode === 'auto') {
                mode = Math.abs(mantissaLength + finalPower) > CalcConfig.TO_STRING_AUTOMATIC_SWITCH_LENGTH ? 'scientific' : 'normal';
            }

            switch (mode) {
                case 'normal':
                    if (finalMantissa === 0n) {
                        return '0';
                    }

                    if (finalPower >= 0) {
                        if (mantissaLength + finalPower > CalcConfig.MAX_TO_STRING_LENGTH) {
                            throw new Error('[BigNumber] Range error: Number is too large to be represented as a string.');
                        }
                        resultString = mantissaStr + '0'.repeat(finalPower);
                    } else {
                        const absPower = -finalPower;
                        if (mantissaLength > absPower) {
                            // 小数点位于尾数内部
                            if (mantissaLength > CalcConfig.MAX_TO_STRING_LENGTH) {
                                throw new Error('[BigNumber] Range error: Number is too large to be represented as a string.');
                            }
                            const decimalPosition = mantissaLength - absPower;
                            resultString = mantissaStr.slice(0, decimalPosition) + '.' + mantissaStr.slice(decimalPosition);
                        } else {
                            // 数字小于 1；前置 "0." 和引导零
                            const leadingZeros = absPower - mantissaLength;
                            if (2 + leadingZeros + mantissaLength > CalcConfig.MAX_TO_STRING_LENGTH) {
                                throw new Error('[BigNumber] Range error: Number is too small to be represented as a string.');
                            }
                            resultString = '0.' + '0'.repeat(leadingZeros) + mantissaStr;
                        }
                    }

                    if (isNegative) {
                        return '-' + resultString;
                    }
                    return resultString;

                case 'scientific': {
                    if (finalMantissa === 0n) {
                        return '0E+0';
                    }

                    const midString = mantissaStr.slice(1);
                    const midLength = midString.length;
                    const scientificPower = BigInt(midLength === 0 ? finalPower : (finalPower + midLength));
                    if (midLength === 0) {
                        resultString = `${mantissaStr}${scientificPower < 0n ? 'E' : 'E+'}${scientificPower.toString()}`;
                    } else {
                        resultString = `${mantissaStr[0]}.${midString}${scientificPower < 0n ? 'E' : 'E+'}${scientificPower.toString()}`;
                    }

                    if (isNegative) {
                        return '-' + resultString;
                    }
                    return resultString;
                }

                default:
                    throw new Error(`[BigNumber] Input error: Invalid mode '${mode}'.`);
            }
        }
    }

    /**
     * 以实部和虚部两个 `BigNumber` 表示的高精度复数；调用方应按只读值使用。
     *
     * @class ComplexNumber
     */
    class ComplexNumber {
        /**
         * 预编译的复数完整语法正则：
         * - 允许空白出现在首尾、项间 +/- 两侧及 * 两侧，禁止出现在数字内部；
         * - 虚部支持 NUM[*]?i、i[*]?NUM、单独 i，杜绝 NUM i NUM 拼接；
         * - 存在第二项时，中间必须有显式的 + 或 - 分隔。
         * @private
         */
        static _COMPLEX_REGEX = (() => {
            const NUM = '(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
            const IMAG = `(?:(?:${NUM})(?:\\s*\\*\\s*)?i|i(?:\\s*\\*\\s*)?(?:${NUM})|i)`;
            const TERM = `(?:${IMAG}|${NUM})`;
            return new RegExp(`^\\s*([+-]?)\\s*(${TERM})(?:\\s*([+-])\\s*(${TERM}))?\\s*$`);
        })();

        /**
         * 从代数字符串、实数、同类对象或内部数组创建复数。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array|object} x - 要转换的实数或复数。
         *   字符串支持代数形式 `a+bi`；二元数组表示 `[real, imag]`，三元数值数组表示
         *   `[power, mantissa, acc]`；已有实例按指定精度复制。含歧义或多个虚数单位的字符串会被拒绝。
         * @param {object} [options={}] - 构造精度与缩放选项；对象本身不会被修改。
         * @param {number} [options.acc] - 实部和虚部共同采用的正整数计算精度；省略时优先沿用输入精度，
         *   未自带精度的分量采用 `CalcConfig.globalCalcAccuracy`。`[real, imag]` 的两分量对齐至较低精度。
         * @param {number} [options.pow=0] - 同时施加于实部、虚部的十进制指数偏移，等价于整体乘以
         *   `10 ** pow`；必须满足底层 `BigNumber` 的安全指数约束。
         * @param {number|[number, number]} [options.noiseMag] - 噪声量级上界；单值用于实数或共同基准，二元数组用于分别指定实部与虚部。
         * @throws {Error} 输入类型或格式无效时抛出。
         */
        constructor(x, {acc, pow = 0, noiseMag} = {}) {
            const hasComponentNoise = Array.isArray(noiseMag);
            const noiseR = hasComponentNoise ? noiseMag[0] : noiseMag;
            const noiseI = hasComponentNoise ? noiseMag[1] : noiseMag;

            switch (Public.typeOf(x)) {
                case 'array': {
                    // 长度为 2: [real, imag]
                    // 长度为 3: [power, mantissa, acc] (一个 BigNumber 序列化数组。若 acc 小于等于0，则按照默认精度构造)
                    const len = x.length;
                    if (![2, 3].includes(len)) {
                        throw new Error('[ComplexNumber] Input error: Array length must be 2 or 3.');
                    }
                    if (len === 2) {
                        let r = new BigNumber(x[0], {acc: acc, pow: pow, noiseMag: noiseR});
                        let i = new BigNumber(x[1], {acc: acc, pow: pow, noiseMag: noiseI});

                        const finalAcc = Math.min(r.acc, i.acc);

                        // 复数的实部和虚部对齐到较低精度，防止低精度分量被误当更高有效位数参与后续运算。
                        if (r.acc > finalAcc) {
                            r = new BigNumber(r, {acc: finalAcc});
                        }
                        if (i.acc > finalAcc) {
                            i = new BigNumber(i, {acc: finalAcc});
                        }

                        this.re = r;
                        this.im = i;
                    } else {
                        this.re = new BigNumber(x, {acc: acc, pow: pow, noiseMag: noiseR});
                        this.im = new BigNumber([0, 0n, this.re.acc]);
                    }
                    break;
                }

                case 'bignumber':
                    this.re = new BigNumber(x, {
                        acc: acc,
                        pow: pow,
                        noiseMag: noiseR
                    });
                    this.im = new BigNumber([0, 0n, this.re.acc]);
                    break;

                case 'complexnumber':
                case 'object': {
                    const realAccuracy = acc ?? x.acc;
                    this.re = new BigNumber(x.re, {acc: realAccuracy, pow: pow, noiseMag: noiseR});
                    this.im = new BigNumber(x.im, {acc: realAccuracy, pow: pow, noiseMag: noiseI});
                    break;
                }

                case 'string': {
                    if (x.length > CalcConfig.MAX_INPUT_STRING_LENGTH) {
                        throw new Error(`[ComplexNumber] Input string length exceeds maximum allowed length of ${CalcConfig.MAX_INPUT_STRING_LENGTH}.`);
                    }

                    const ParseComplex = ComplexNumber._parseComplex(x);
                    this.re = new BigNumber(ParseComplex.re, {acc: acc, pow: pow, noiseMag: noiseR});
                    this.im = new BigNumber(ParseComplex.im, {acc: acc, pow: pow, noiseMag: noiseI});
                    break;
                }

                case 'number':
                case 'bigint':
                    this.re = new BigNumber(x, {acc: acc, pow: pow, noiseMag: noiseR});
                    this.im = new BigNumber([0, 0n, this.re.acc]);
                    break;

                default:
                    throw new Error('[ComplexNumber] Unsupported input type or invalid number format.');
            }

            this.onlyReal = this.im.mantissa === 0n;
            this.acc = Math.min(this.re.acc, this.im.acc);
        }

        /**
         * 自定义 `Object.prototype.toString.call()` 的返回值。
         * 这使得 `Public.typeOf` 对 `ComplexNumber` 实例返回 `complexnumber`。
         *
         * @readonly
         * @type {string}
         */
        get [Symbol.toStringTag]() {
            return 'ComplexNumber';
        }

        /**
         * 一个健壮的复数解析器，能从字符串中提取实部和虚部。
         * 此方法设计用于处理多种常见的复数格式，包括：
         *   - 标准代数形式: "a+bi", "a-bi", "a + bi"
         *   - 纯实数或纯虚数: "a", "bi", "-bi"
         *   - 科学记数法: "-1.23e-4 + 5.67e+8i"
         *   - J/j 作为虚数单位: "3+4j"
         *   - 乘号和顺序变化: "3+i*4", "i*4+3"
         *   - 隐式系数为 1: "a+i", "a-i", "i", "-i"
         *
         * @private
         *
         * @param {string} complexString - 代数形式的完整复数字符串；支持实数、纯虚数、`a±bi` 及
         *   科学记数法分量。正负号只有在不属于指数时才分隔实部和虚部，多个 `i` 或空分量会抛错。
         * @returns {{re:string,im:string}} 已分离但尚未构造高精度数的两个十进制分量；`re` 不含
         *   虚数单位，`im` 去除末尾 `i` 并保留正负号。纯实数补 `im:'0'`，纯虚数补 `re:'0'`，
         *   裸 `i`/`-i` 分别把虚部规范化为 `1`/`-1`。
         * @throws {Error} 如果输入字符串的格式无效或不明确。
         */
        static _parseComplex(complexString) {
            // 仅统一虚数单位并移除数字间的千分位下划线，不盲目删空白、不做字符置换。
            const normalized = complexString
                .replace(/[JjI]/g, 'i')
                .replace(/\[i]/g, 'i')
                .replace(/(?<=\d)_(?=\d)/g, '');

            const match = normalized.match(ComplexNumber._COMPLEX_REGEX);
            if (!match) {
                throw new Error(`[ComplexNumber] Invalid complex number format: '${complexString}'.`);
            }

            const [, sign1, term1, sign2, term2] = match;
            const terms = term2 !== undefined
                          ? [[sign1, term1], [sign2, term2]]
                          : [[sign1, term1]];

            let realPart = '0', hasReal = false;
            let imagPart = '0', hasImag = false;

            for (const [sign, rawTerm] of terms) {
                const prefix = sign === '-' ? '-' : '';
                if (rawTerm.includes('i')) {
                    if (hasImag) {
                        throw new Error(`[ComplexNumber] Invalid complex number format: '${complexString}'.`);
                    }
                    hasImag = true;
                    const mag = rawTerm === 'i' ? '1' : rawTerm.replace(/[i*\s]/g, '');
                    imagPart = prefix + mag;
                } else {
                    if (hasReal) {
                        throw new Error(`[ComplexNumber] Invalid complex number format: '${complexString}'.`);
                    }
                    hasReal = true;
                    realPart = prefix + rawTerm;
                }
            }

            return {re: realPart, im: imagPart};
        }

        /**
         * 判断当前 ComplexNumber 实例的值是否等于零。
         * 该方法要求此示例实部和虚部都必须为 0。
         * 在高精度计算中，这是判断数值是否为绝对零的最快方式。
         * @returns {boolean} 如果值为零返回 `true`，否则返回 `false`。
         */
        isZero() {
            return this.re.mantissa === 0n && this.im.mantissa === 0n;
        }

        /**
         * 返回 ComplexNumber 实例的内部嵌套数组表示。
         * 它通过递归调用其 `re` 和 `im` 组件（它们是 BigNumber 实例）的 `valueOf` 方法来工作。
         * @returns {[[number,bigint,number], [number,bigint,number]]} `[realTuple, imagTuple]` 快照；
         *   两个三元组都采用 `BigNumber.valueOf()` 的 `[power, mantissa, acc]` 顺序。外层和内层均为新数组，
         *   可直接构造等值 `ComplexNumber` 而不会共享可变容器。
         */
        valueOf() {
            return [this.re.valueOf(), this.im.valueOf()];
        }

        /**
         * 将 ComplexNumber 实例转换为内部数学词元字符串。
         *
         * @param {object} [options={}] - 本次转换的格式化选项。
         * @param {number} [options.acc=this.acc] - 传给实部、虚部或极坐标分量的正整数有效位数。
         * @param {'algebra'|'polar'} [options.printMode=CalcConfig.globalPrintMode] - `algebra` 使用 `[i]` 输出代数形式，
         *   `polar` 以 `[toPolar]` 连接模与主辐角。纯实输入直接格式化实部。
         * @param {'auto'|'normal'|'scientific'} [options.mode='auto'] - 传给各 `BigNumber` 分量的记数法；
         *   `auto` 可分别为各分量选择普通或科学记数法。
         * @returns {string} 可供词元解析器读取的数值表达式。
         * @throws {Error} 非实输入的 `printMode` 无效，或分量转换失败时抛出。
         */
        toString({acc = this.acc, printMode = CalcConfig.globalPrintMode, mode = 'auto'} = {}) {
            if (this.onlyReal) {
                return this.re.toString({acc: acc, mode: mode});
            }

            switch (printMode) {
                case 'algebra': {
                    const reStr = this.re.toString({acc: acc, mode: mode});
                    const rawImStr = this.im.toString({acc: acc, mode: mode});
                    const isOne = ['1', '1E+0'].includes(rawImStr);
                    const isNegOne = ['-1', '-1E+0'].includes(rawImStr);
                    const imStr = rawImStr.includes('E') ? `${rawImStr}*` : rawImStr;

                    if (['0', '0E+0'].includes(reStr)) {
                        if (isOne) {
                            return '[i]';
                        }
                        if (isNegOne) {
                            return '-[i]';
                        }
                        return `${imStr}[i]`;
                    }

                    if (this.im.isNegative()) {
                        return isNegOne ? `${reStr}-[i]` : `${reStr}${imStr}[i]`;
                    } else {
                        return isOne ? `${reStr}+[i]` : `${reStr}+${imStr}[i]`;
                    }
                }

                case 'polar': {
                    // 计算模长和辐角
                    const modulus = MathPlus.abs(this).re.toString({acc: acc, mode: mode});
                    let argument = MathPlus.arg(this).re.toString({acc: acc, mode: mode});
                    if (argument.includes('E')) {
                        argument = `(${argument})`;
                    }

                    if (['0', '0E+0'].includes(argument)) {
                        return modulus;
                    }
                    return `${modulus}[toPolar]${argument}`;
                }

                default:
                    throw new Error(`[ComplexNumber] Input error: Invalid printMode '${printMode}'.`);
            }
        }
    }

    /**
     * 提供基于 `BigNumber` 和 `ComplexNumber` 的数学运算。
     *
     * @class MathPlus
     */
    class MathPlus {
        /** @private */
        static _ExpressionSyntaxError = class extends SyntaxError {
            name = 'ExpressionSyntaxError';
        };

        /**
         * @private
         *
         * 表达式解析只保留最近两份字符串函数体的指令；对应 f、g，避免跨次求值重复编译及缓存无限增长。
         */
        static _customFuncCache = new Map();

        // 词元只选择复核规则。默认按分量判零，其他规则在此基础上增加条件或处理步骤。
        static _operandChecks = {
            zero: {},
            pole: {checkPole: true},
            // 升精复算时仍要清理表达式除数，内部算法的中间比值保持原样。
            divisor: {clean: true},
            // 实指数是否需要判零取决于复核后的底数。
            exponent: {when: (base, exponent) => !exponent.onlyReal || Public.cleanNoise(base).isZero()}
        };

        // 所有已登记的规则都传递已有候选值。能从相消中保留精确项的规则还须指定右项的符号。
        static _operandFallbacks = {
            sum: {rightTerm: value => value},
            difference: {rightTerm: value => MathPlus.oppositeNumber(value)},
            propagate: {}
        };

        /**
         * 阻止实例化静态工具类。
         *
         * @throws {Error} 始终抛出。
         */
        constructor() {
            throw new Error('[MathPlus] MathPlus is a static class and should not be instantiated.');
        }

        /**
         * 解析复数输入；已有实例仅在需要统一或变更分量精度时重新构造。
         *
         * @private
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array|object} x - `ComplexNumber` 可接受的数值表示。
         * @param {number} [acc] - 目标有效位数；省略时沿用输入精度或构造器默认规则。
         * @returns {ComplexNumber} 解析后的复数；两分量已满足目标精度时直接返回原复数实例。
         */
        static _complexInput(x, acc) {
            if (x instanceof ComplexNumber) {
                acc ??= x.acc;
                if (x.re.acc === acc && x.im.acc === acc) {
                    return x;
                }
            }
            return new ComplexNumber(x, {acc});
        }

        /**
         * 合并新增的噪声上界，并复用无需更新的实数实例。
         *
         * @private
         * @param {BigNumber} value - 携带现有噪声上界的实数。
         * @param {number} noiseMag - 新估算出的十进制噪声量级上界。
         * @returns {BigNumber} 采用较大噪声上界的新实数实例，或已满足该上界的原实例。
         */
        static _withNoise(value, noiseMag) {
            return noiseMag > value.noiseMag ? new BigNumber(value, {noiseMag}) : value;
        }

        /**
         * 按只读约定复用数值实例；仅在入口解析外部输入，纯实数保留为 BigNumber。
         * @private
         * @param {*} x - 与公开算术接口相同的输入。
         * @returns {BigNumber|ComplexNumber} 实数分量或非实复数。
         */
        static _arithmeticInput(x) {
            if (x instanceof BigNumber) {
                return x;
            }
            if (typeof x === 'number' || typeof x === 'bigint' || (Array.isArray(x) && x.length === 3)) {
                return new BigNumber(x);
            }
            const parsed = x instanceof ComplexNumber ? x : new ComplexNumber(x);
            const input = MathPlus._complexInput(parsed);
            return input.onlyReal ? input.re : input;
        }

        /**
         * 在输入的工作精度下同时计算实数双曲正弦和双曲余弦。
         * 小参数采用同号级数，其余复用指数及倒数；极小参数保留首项并记录截断噪声。
         * @private
         * @param {BigNumber} x - 实数自变量。
         * @returns {[BigNumber, BigNumber]} 依次为 sinh(x) 和 cosh(x)。
         */
        static _realSinhCosh(x) {
            const acc = x.acc;
            const one = new BigNumber(1n, {acc});
            if (x.isZero()) {
                return [x, one];
            }

            const mag = BigNumber.getMag(x);
            // 由 |x| < 10^(mag+1) 可知，极小时平方修正低于工作精度，也无需构造可能下溢的 x²。
            if (2 * (mag + 1) <= -acc) {
                const maxMag = Math.max(mag, x.noiseMag) + 1;
                return [MathPlus._withNoise(x, 3 * maxMag), MathPlus._withNoise(one, 2 * maxMag)];
            }

            if (mag < -1) {
                const square = MathPlus.realTimes(x, x);
                const minMag = mag - acc - 1;
                let sinh = x;
                let term = x;
                let i = 1;
                // 相邻项同号，每次至少缩小两个数量级，按 sinh 的相对精度停止。
                while (BigNumber.getMag(term) > minMag) {
                    term = MathPlus._divideApprox(
                        MathPlus.realTimes(term, square),
                        new BigNumber(BigInt(2 * i) * BigInt(2 * i + 1), {acc})
                    );
                    sinh = MathPlus.realPlus(sinh, term);
                    i++;
                }
                const cosh = MathPlus.sqrt(MathPlus.realPlus(one, MathPlus.realTimes(sinh, sinh))).re;
                return [sinh, cosh];
            }

            const negative = x.isNegative();
            const exp = MathPlus.exp(negative ? MathPlus.oppositeNumber(x) : x).re;
            const inverse = MathPlus.realDivide(one, exp);
            const half = new BigNumber(5n, {pow: -1, acc});
            const sinh = MathPlus.realTimes(half, MathPlus.realMinus(exp, inverse));
            const cosh = MathPlus.realTimes(half, MathPlus.realPlus(exp, inverse));

            return [negative ? MathPlus.oppositeNumber(sinh) : sinh, cosh];
        }

        /**
         * 在零附近用奇次幂级数计算 arsh 或 arth，避免与 1 相加减时丢失微小分量。
         * 实部和虚部分别检查收敛，返回时保留截断噪声并舍入到输入精度。
         * @private
         * @param {ComplexNumber} input - 实部和虚部的绝对值均小于 0.1 的输入。
         * @param {'arsh'|'arth'} name - 需要计算的反双曲函数。
         * @returns {ComplexNumber} 按输入精度舍入的级数和。
         */
        static _inverseHyperbolicSeries(input, name) {
            const acc = input.acc;
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);
            const mag = Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im));

            // 三次及更高次修正已低于工作精度时直接保留输入，避免极小参数的平方下溢。
            if (2 * (mag + 1) <= -workAcc) {
                return new ComplexNumber([
                    MathPlus._withNoise(input.re, BigNumber.getMag(input.re) + 2 * (mag + 1) + 1),
                    MathPlus._withNoise(input.im, BigNumber.getMag(input.im) + 2 * (mag + 1) + 1)
                ], {acc});
            }

            const square = MathPlus.times(workInput, workInput);
            const minReMag = BigNumber.getMag(input.re) - workAcc - 1;
            const minImMag = BigNumber.getMag(input.im) - workAcc - 1;
            const max = Math.max(workAcc, CalcConfig.globalCalcAccuracy, 16) + 5;
            let result = workInput;
            let term = workInput;
            let i = 1;
            // arth 的相邻项比为 z²(2i-1)/(2i+1)，arsh 为 -z²(2i-1)²/(2i(2i+1))。
            // 分别检查实部和虚部的相对精度，避免较小分量被较大分量掩盖。
            for (; (BigNumber.getMag(term.re) > minReMag || BigNumber.getMag(term.im) > minImMag) && i < max; i++) {
                const odd = BigInt(2 * i - 1);
                term = MathPlus._divideWith(
                    MathPlus.times(MathPlus.times(term, square), [0, name === 'arsh' ? -odd * odd : odd, workAcc]),
                    [0, BigInt(2 * i + 1) * (name === 'arsh' ? BigInt(2 * i) : 1n), workAcc],
                    MathPlus._divideApprox
                );
                result = MathPlus.plus(result, term);
            }

            if (i >= max) {
                throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: ${name}. Input: ${input.toString()}`);
            }

            return new ComplexNumber([
                MathPlus._withNoise(result.re, Math.max(BigNumber.getMag(term.re), term.re.noiseMag)),
                MathPlus._withNoise(result.im, Math.max(BigNumber.getMag(term.im), term.im.noiseMag))
            ], {acc});
        }

        /**
         * 计算一个 BigNumber 或 ComplexNumber 的相反数。
         *
         * @param {BigNumber|ComplexNumber|string|number} x - 需要取反的值；`BigNumber` 返回同类型新实例，
         *   其余可转换输入统一返回 `ComplexNumber`，传入对象本身不会被修改。
         * @returns {BigNumber|ComplexNumber} 输入值的相反数。
         */
        static oppositeNumber(x) {
            switch (Public.typeOf(x)) {
                case 'bignumber': {
                    const result = new BigNumber(-x.mantissa, {pow: x.power, acc: x.acc, noiseMag: x.noiseMag});
                    if (x[BigNumber._ratio]) {
                        result[BigNumber._ratio] = x[BigNumber._ratio];
                    }
                    return result;
                }

                case 'complexnumber':
                    return new ComplexNumber([MathPlus.oppositeNumber(x.re), MathPlus.oppositeNumber(x.im)]);

                default: {
                    const input = MathPlus._complexInput(x);
                    return MathPlus.oppositeNumber(input);
                }
            }
        }

        /** 非负整数的最大公约数，供超限分数约分使用。
         * @private
         */
        static _gcd(a, b) {
            if (a === 1n || b === 1n) {
                return 1n;
            }
            while (b !== 0n) {
                const remainder = a % b;
                a = b;
                b = remainder;
            }
            return a;
        }

        /**
         * 仅在分子或分母超限时约分。避免一次普通长除法也需要执行大量大整数取余。
         * @private
         */
        static _boundedRatio(p, q, limit) {
            if (p >= limit || q >= limit) {
                const factor = MathPlus._gcd(p, q);
                p /= factor;
                q /= factor;
                if (p >= limit || q >= limit) {
                    return;
                }
            }
            return {p, q};
        }

        /**
         * 将精确的十进制数或商转为分数。先限制位移，避免为极端指数展开十次幂。
         * @private
         */
        static _decimalRatio(numerator, denominator, power, acc) {
            if (Math.abs(power) > 2 * acc) {
                return;
            }

            const limit = BigNumber.pow10(2 * acc);
            let p = numerator < 0n ? -numerator : numerator;
            let q = denominator < 0n ? -denominator : denominator;
            if (p >= limit || q >= limit) {
                return;
            }

            if (power > 0) {
                p *= BigNumber.pow10(power);
            } else if (power < 0) {
                q *= BigNumber.pow10(-power);
            }
            return MathPlus._boundedRatio(p, q, limit);
        }

        /**
         * 至少一项有未舍入分数时，直接用分数做四则运算，避免十进制近似值提前相消。
         * 未知误差或超出规模限制时返回 undefined，交给原有十进制运算核传播噪声。
         * @private
         */
        static _ratioResult(a, b, operator, acc) {
            const left = a[BigNumber._ratio], right = b[BigNumber._ratio];
            if ((!left && a.noiseMag !== -Infinity) || (!right && b.noiseMag !== -Infinity)) {
                return;
            }

            const limit = BigNumber.pow10(2 * acc);
            // 降精度时，先检查已有分数约分后是否仍能放入较小的上限。
            const x = !left ? MathPlus._decimalRatio(a.mantissa, 1n, a.power, acc) :
                      a.acc === acc ? left : MathPlus._boundedRatio(left.p, left.q, limit);
            const y = !right ? MathPlus._decimalRatio(b.mantissa, 1n, b.power, acc) :
                      b.acc === acc ? right : MathPlus._boundedRatio(right.p, right.q, limit);
            if (!x || !y) {
                return;
            }

            let p, q;
            if (operator === '+') {
                const u = a.isNegative() ? -x.p : x.p;
                const v = b.isNegative() ? -y.p : y.p;
                const same = x.q === y.q;
                p = same ? u + v : u * y.q + v * x.q;
                q = same ? x.q : x.q * y.q;
            } else {
                // 除法先交换右项的分子分母。相等的交叉项可直接消去。
                const top = operator === '/' ? y.q : y.p;
                const bottom = operator === '/' ? y.p : y.q;
                p = (x.p === bottom ? 1n : x.p) * (x.q === top ? 1n : top);
                q = (x.p === bottom ? 1n : bottom) * (x.q === top ? 1n : x.q);
                if (a.isNegative() !== b.isNegative()) {
                    p = -p;
                }
            }

            if (p === 0n) {
                return new BigNumber(0n, {acc});
            }
            const ratio = MathPlus._boundedRatio(p < 0n ? -p : p, q, limit);
            if (!ratio) {
                return;
            }
            // 只记录本次舍入的误差。能够精确表示的结果直接恢复为普通十进制数。
            const signed = p < 0n ? -ratio.p : ratio.p;
            const result = ratio.q === 1n ? new BigNumber(signed, {acc}) :
                           MathPlus._divideDecimal(signed, ratio.q, 0, acc, -Infinity);
            if (result.noiseMag !== -Infinity) {
                result[BigNumber._ratio] = ratio;
            }
            return result;
        }

        /**
         * 纯实数加法核，先尝试精确分数，再按十进制对齐尾数。
         * @param {BigNumber} reA - 第一个操作数。
         * @param {BigNumber} reB - 第二个操作数。
         * @returns {BigNumber} 新的实数结果。
         */
        static realPlus(reA, reB) {
            const resultAcc = Math.min(reA.acc, reB.acc);
            if (reA[BigNumber._ratio] || reB[BigNumber._ratio]) {
                const exact = MathPlus._ratioResult(reA, reB, '+', resultAcc);
                if (exact) {
                    return exact;
                }
            }
            const combinedNoiseMag = Math.max(reA.noiseMag ?? -Infinity, reB.noiseMag ?? -Infinity);

            if (reA.isZero()) {
                return new BigNumber(reB, {acc: resultAcc});
            }
            if (reB.isZero()) {
                return new BigNumber(reA, {acc: resultAcc});
            }

            let mantissaA = reA.mantissa;
            let mantissaB = reB.mantissa;
            const powerDifference = reB.power - reA.power;

            const guardAcc = resultAcc + 5;
            if (powerDifference > guardAcc) {
                // 快路径：即使 mA 占满 reA.acc 位也追不上，O(1) 直接返回
                if (powerDifference > reA.acc + guardAcc) {
                    return new BigNumber(reB, {
                        acc: resultAcc,
                        noiseMag: Math.max(combinedNoiseMag, reA.power + reA.acc - 1)
                    });
                }
                const magA = BigNumber.getMag(reA);
                const magB = BigNumber.getMag(reB);
                if (magB - magA > guardAcc) {
                    return new BigNumber(reB, {
                        acc: resultAcc,
                        noiseMag: Math.max(combinedNoiseMag, magA)
                    });
                }
            } else if (powerDifference < -guardAcc) {
                if (-powerDifference > reB.acc + guardAcc) {
                    return new BigNumber(reA, {
                        acc: resultAcc,
                        noiseMag: Math.max(combinedNoiseMag, reB.power + reB.acc - 1)
                    });
                }
                const magA = BigNumber.getMag(reA);
                const magB = BigNumber.getMag(reB);
                if (magA - magB > guardAcc) {
                    return new BigNumber(reA, {
                        acc: resultAcc,
                        noiseMag: Math.max(combinedNoiseMag, magB)
                    });
                }
            }

            if (powerDifference < 0) {
                // 对齐到较小的十进制指数后再相加尾数，保持 `mantissa * 10^power` 表示一致。
                mantissaA *= BigNumber.pow10(-powerDifference);
            } else if (powerDifference > 0) {
                mantissaB *= BigNumber.pow10(powerDifference);
            }

            const resultMantissa = mantissaA + mantissaB;
            const resultPower = Math.min(reA.power, reB.power);

            return new BigNumber(resultMantissa, {
                pow: resultPower,
                acc: resultAcc,
                noiseMag: combinedNoiseMag
            });
        }

        /**
         * 纯实数乘法核，先尝试精确分数，再按十进制相乘。
         * @param {BigNumber} reA - 第一个操作数。
         * @param {BigNumber} reB - 第二个操作数。
         * @returns {BigNumber} 新的实数结果。
         */
        static realTimes(reA, reB) {
            const resultAcc = Math.min(reA.acc, reB.acc);
            if (reA[BigNumber._ratio] || reB[BigNumber._ratio]) {
                const exact = MathPlus._ratioResult(reA, reB, '*', resultAcc);
                if (exact) {
                    return exact;
                }
            }
            // (m1 * 10^p1)(m2 * 10^p2) = (m1m2) * 10^(p1+p2)。
            const resultMantissa = reA.mantissa * reB.mantissa;
            const resultPower = reA.power + reB.power;

            const noiseA = reA.noiseMag ?? -Infinity;
            const noiseB = reB.noiseMag ?? -Infinity;
            const propagatedNoise = (reA.isZero() || reB.isZero()) ? -Infinity : Math.max(
                noiseA === -Infinity ? -Infinity : noiseA + BigNumber.getMag(reB),
                noiseB === -Infinity ? -Infinity : noiseB + BigNumber.getMag(reA),
                noiseA === -Infinity || noiseB === -Infinity ? -Infinity : noiseA + noiseB
            );

            return new BigNumber(resultMantissa, {
                pow: resultPower,
                acc: resultAcc,
                noiseMag: propagatedNoise
            });
        }

        /**
         * 纯实数除法核，按目标精度执行银行家舍入并传播噪声。
         * @param {BigNumber} reA - 第一个操作数。
         * @param {BigNumber} reB - 第二个操作数。
         * @returns {BigNumber} 新的实数结果。
         */
        static realDivide(reA, reB) {
            if ((reA[BigNumber._ratio] || reB[BigNumber._ratio]) && !reB.isZero()) {
                const exact = MathPlus._ratioResult(reA, reB, '/', Math.min(reA.acc, reB.acc));
                if (exact) {
                    return exact;
                }
            }
            const result = MathPlus._divideApprox(reA, reB);
            if (reA.noiseMag === -Infinity && reB.noiseMag === -Infinity && result.noiseMag !== -Infinity) {
                const ratio = MathPlus._decimalRatio(reA.mantissa, reB.mantissa, reA.power - reB.power, result.acc);
                if (ratio) {
                    result[BigNumber._ratio] = ratio;
                }
            }
            return result;
        }

        /**
         * 按十进制近似值计算商并传播噪声。级数和牛顿迭代直接使用此路径，
         * 避免反复约分或将近似初值当作精确分数。
         * @private
         */
        static _divideApprox(reA, reB) {
            if (reB.isZero()) {
                throw new Error('[MathPlus] mathematical error: Division by zero.');
            }

            const resultAcc = Math.min(reA.acc, reB.acc);
            if (reA.isZero()) {
                return new BigNumber(0n, {acc: resultAcc});
            }

            const noiseA = reA.noiseMag ?? -Infinity;
            const noiseB = reB.noiseMag ?? -Infinity;
            let noise = -Infinity;
            if (noiseA !== -Infinity || noiseB !== -Infinity) {
                const magB = BigNumber.getMag(reB);
                noise = Math.max(noiseA - magB, noiseB + BigNumber.getMag(reA) - 2 * magB);
            }
            return MathPlus._divideDecimal(reA.mantissa, reB.mantissa, reA.power - reB.power, resultAcc, noise);
        }

        /**
         * 十进制除法与分数转十进制共用整数余数判定，恰好在中点时向偶数舍入。
         * @param {bigint} numerator - 非零分子。
         * @param {bigint} denominator - 非零分母。
         * @param {number} power - 商的十进制缩放指数。
         * @param {number} resultAcc - 结果的有效位数。
         * @param {number} divisionNoise - 输入误差传播到商的噪声量级上界。
         * @returns {BigNumber} 舍入后的商。
         * @private
         */
        static _divideDecimal(numerator, denominator, power, resultAcc, divisionNoise) {
            const negative = (numerator < 0n) !== (denominator < 0n);
            let p = numerator < 0n ? -numerator : numerator;
            let q = denominator < 0n ? -denominator : denominator;
            // 按位数差缩放后，整数商有 acc 或 acc+1 位。多出一位时先调整除数。
            let shift = resultAcc + BigNumber.decimalLengthBigInt(q) - BigNumber.decimalLengthBigInt(p);
            if (shift > 0) {
                p *= BigNumber.pow10(shift);
            } else if (shift < 0) {
                q *= BigNumber.pow10(-shift);
            }
            if (p >= q * BigNumber.pow10(resultAcc)) {
                q *= 10n;
                shift--;
            }

            const resultPower = power - shift;
            let quotient = p / q;
            const remainder = p - quotient * q;
            if (remainder !== 0n) {
                divisionNoise = Math.max(divisionNoise, resultPower - 1);
                const twice = remainder * 2n;
                if (twice > q || (twice === q && (quotient & 1n) === 1n)) {
                    quotient++;
                }
            }

            return new BigNumber(negative ? -quotient : quotient, {
                pow: resultPower,
                acc: resultAcc,
                noiseMag: divisionNoise
            });
        }

        /**
         * 纯实数减法，不经过复数接口。
         * @param {BigNumber} a - 被减数。
         * @param {BigNumber} b - 减数。
         * @returns {BigNumber} 差。
         */
        static realMinus(a, b) {
            return MathPlus.realPlus(a, MathPlus.oppositeNumber(b));
        }

        /** 从第 0 项开始，按正负交替的符号累加实数级数。 */
        static _addAlternatingTerm(sum, term, index) {
            return index % 2 === 0 ? MathPlus.realPlus(sum, term) : MathPlus.realMinus(sum, term);
        }

        /**
         * 提取复数的实部。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 可由 `ComplexNumber` 构造的输入；
         *   返回值复制其实部并将虚部置零，不修改原实例。
         * @returns {ComplexNumber} 以纯实数表示的实部。
         */
        static re(x) {
            const input = MathPlus._complexInput(x);
            return new ComplexNumber(input.re);
        }

        /**
         * 提取复数的虚部。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 可由 `ComplexNumber` 构造的输入；
         *   返回值把原虚部作为纯实数保存，而不是返回带虚数单位的分量。
         * @returns {ComplexNumber} 以纯实数表示的虚部。
         */
        static im(x) {
            const input = MathPlus._complexInput(x);
            return new ComplexNumber(input.im);
        }

        /**
         * 计算复数在 (-π, π] 内的辐角，等价于 atan2(im, re)。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 非零实数或复数；结果采用
         *   `(-π, π]` 内的主辐角。零值没有唯一辐角，调用方不应依赖其结果。
         * @returns {ComplexNumber} 以弧度表示的辐角。
         */
        static arg(x) {
            // 先按分量自身噪声确定所在象限，保留支割线两侧的精确小量。
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;
            const zero = new ComplexNumber([0, 0n, acc]);

            if (input.re.isZero()) {
                if (input.onlyReal) {
                    throw new Error('[MathPlus] The argument of 0 is undefined.');
                }
                return MathPlus.divide(
                    BigNumber.approximateConstant(CalcConfig.constants.pi),
                    [0, input.im.isNegative() ? -2n : 2n, acc]
                );
            }
            if (input.onlyReal) {
                return input.re.isPositive() ? zero : new ComplexNumber(BigNumber.approximateConstant(CalcConfig.constants.pi, acc));
            }

            // 按实部符号修正 arctan(im/re) 的象限。
            const result = MathPlus.arctan(MathPlus.divide(input.im, input.re));

            if (input.re.isNegative()) {
                const pi = BigNumber.approximateConstant(CalcConfig.constants.pi);
                return input.im.isNegative() ? MathPlus.minus(result, pi) : MathPlus.plus(result, pi);
            }

            return result;
        }

        /**
         * 计算一个复数的共轭复数。
         * 共轭复数的实部与原数相同，虚部符号相反 (a + bi → a - bi)。
         * 这个实现通过复用 oppositeNumber 辅助方法来提高代码的抽象性和可读性。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 输入值。可以是表示复数或实数的任何受支持的类型。
         * @returns {ComplexNumber} 一个新的 ComplexNumber 实例，代表输入值的共轭复数。
         */
        static conj(x) {
            const input = MathPlus._complexInput(x);

            return new ComplexNumber([input.re, MathPlus.oppositeNumber(input.im)]);
        }

        /**
         * 将极坐标 (r, θ) 转换为笛卡尔坐标下的复数 (x + yi)。
         * - 计算公式为：r * (cos(θ) + i * sin(θ))。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 极坐标模长 `r`；应为非负实数，
         *   其精度参与最终实部、虚部的有效位数计算。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 以弧度表示的辐角 `θ`；应为实数，
         *   可超出一个周期，三角函数会自行归约。
         * @returns {ComplexNumber} 代表转换后笛卡尔坐标的 ComplexNumber 实例。
         */
        static toPolar(a, b) {
            const inputA = MathPlus._arithmeticInput(a);
            const inputB = MathPlus._complexInput(b);
            const acc = Math.min(inputA.acc, inputB.acc);
            const cosTheta = MathPlus.cos(inputB);
            const sinTheta = MathPlus.sin(inputB);
            const complexExponential = MathPlus.plus(
                cosTheta,
                [MathPlus.oppositeNumber(sinTheta.im), sinTheta.re]
            );
            const result = MathPlus.times(inputA, complexExponential);
            return MathPlus._complexInput(result, acc);
        }

        /**
         * 计算两个数的和。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 第一个加数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 第二个加数。
         * @returns {ComplexNumber} 代表两个数之和的 ComplexNumber 实例。
         */
        static plus(a, b) {
            const numberA = MathPlus._arithmeticInput(a);
            const numberB = MathPlus._arithmeticInput(b);
            if (numberA instanceof BigNumber && numberB instanceof BigNumber) {
                return new ComplexNumber(MathPlus.realPlus(numberA, numberB));
            }

            const inputA = numberA instanceof ComplexNumber ? numberA : new ComplexNumber(numberA);
            const inputB = numberB instanceof ComplexNumber ? numberB : new ComplexNumber(numberB);

            const resultRe = MathPlus.realPlus(inputA.re, inputB.re);
            const resultIm = MathPlus.realPlus(inputA.im, inputB.im);
            return new ComplexNumber([resultRe, resultIm]);
        }

        /**
         * 计算两个数的差 (a - b)。
         * 纯实数直接调用实数核，复数分别计算实部和虚部的差。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 被减数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 减数。
         * @returns {ComplexNumber} 代表两个数之差的 ComplexNumber 实例。
         */
        static minus(a, b) {
            const numberA = MathPlus._arithmeticInput(a);
            const numberB = MathPlus._arithmeticInput(b);
            if (numberA instanceof BigNumber && numberB instanceof BigNumber) {
                return new ComplexNumber(MathPlus.realMinus(numberA, numberB));
            }

            const inputA = numberA instanceof ComplexNumber ? numberA : new ComplexNumber(numberA);
            const inputB = numberB instanceof ComplexNumber ? numberB : new ComplexNumber(numberB);

            const resultRe = MathPlus.realMinus(inputA.re, inputB.re);
            const resultIm = MathPlus.realMinus(inputA.im, inputB.im);
            return new ComplexNumber([resultRe, resultIm]);
        }

        /**
         * 计算两个数的乘积。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 第一个乘数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 第二个乘数。
         * @returns {ComplexNumber} 代表两个数乘积的 ComplexNumber 实例。
         */
        static times(a, b) {
            const numberA = MathPlus._arithmeticInput(a);
            const numberB = MathPlus._arithmeticInput(b);
            if (numberA instanceof BigNumber && numberB instanceof BigNumber) {
                return new ComplexNumber(MathPlus.realTimes(numberA, numberB));
            }

            const inputA = numberA instanceof ComplexNumber ? numberA : new ComplexNumber(numberA);
            const inputB = numberB instanceof ComplexNumber ? numberB : new ComplexNumber(numberB);

            const ac = MathPlus.realTimes(inputA.re, inputB.re);
            const bd = MathPlus.realTimes(inputA.im, inputB.im);
            const ad = MathPlus.realTimes(inputA.re, inputB.im);
            const bc = MathPlus.realTimes(inputA.im, inputB.re);

            // (a+bi)(c+di) = (ac-bd) + (ad+bc)i。
            return new ComplexNumber([MathPlus.realMinus(ac, bd), MathPlus.realPlus(ad, bc)]);
        }

        /**
         * 计算两个数的商 (a / b)。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 被除数，可为实数或复数；
         *   结果精度由两个操作数的可用精度共同限制。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 非零除数；复数分支通过共轭有理化，
         *   实数零和复数零都会在执行除法前被拒绝。
         * @returns {ComplexNumber} 代表两个数之商的 ComplexNumber 实例。
         * @throws {Error} 如果除数为零。
         */
        static divide(a, b) {
            return MathPlus._divideWith(a, b, MathPlus.realDivide);
        }

        /**
         * 复用实数分派和复数有理化，允许近似迭代指定十进制除法核。
         * @private
         */
        static _divideWith(a, b, divideReal) {
            const numberA = MathPlus._arithmeticInput(a);
            const numberB = MathPlus._arithmeticInput(b);
            if (numberA instanceof BigNumber && numberB instanceof BigNumber) {
                return new ComplexNumber(divideReal(numberA, numberB));
            }

            const inputA = numberA instanceof ComplexNumber ? numberA : new ComplexNumber(numberA);
            const inputB = numberB instanceof ComplexNumber ? numberB : new ComplexNumber(numberB);

            if (inputB.isZero()) {
                throw new Error('[MathPlus] mathematical error: Division by zero.');
            }
            const conjB = MathPlus.conj(inputB);
            // 复数除法乘以分母的共轭，使分母化为实数。
            const numerator = MathPlus.times(inputA, conjB);
            const denominator = MathPlus.times(inputB, conjB);
            return new ComplexNumber([
                divideReal(numerator.re, denominator.re),
                divideReal(numerator.im, denominator.re)
            ]);
        }

        /**
         * 按向下取整的商计算实数余数；非零余数沿用除数符号。
         * 被除数指数较大时用模幂约简；对齐除数时所需的位数由被除数尾数长度限定。
         *
         * @private
         * @param {BigNumber} a - 被除数。
         * @param {BigNumber} b - 非零除数。
         * @param {number} acc - 结果的有效位数。
         * @returns {BigNumber} 实数余数；除数的噪声按商的数量级传播，可靠除数的上边界附近可按容差归零。
         */
        static _realMod(a, b, acc) {
            if (a.isZero()) {
                return new BigNumber(0n, {acc});
            }

            const oppositeSigns = a.isNegative() !== b.isNegative();
            const absA = a.isNegative() ? -a.mantissa : a.mantissa;
            const absB = b.isNegative() ? -b.mantissa : b.mantissa;
            const lenA = BigNumber.decimalLengthBigInt(absA);
            const lenB = BigNumber.decimalLengthBigInt(absB);
            const powerA = BigInt(a.power);
            const powerB = BigInt(b.power);

            const magB = powerB + BigInt(lenB - 1);
            const magDiff = powerA + BigInt(lenA - 1) - magB;
            const effectiveDigits = Math.max(1, Math.floor(0.9 * acc), acc - 8);
            const margin = Math.min(4, Math.max(0, acc - effectiveDigits));
            const edgeMargin = Math.min(2, margin);
            const divisorIsReliable = b.noiseMag === -Infinity || b.noiseMag + margin < Number(magB);

            // 除数噪声乘以商后的量级与被除数噪声取较大值，零商无需传播除数噪声。
            const noiseForQuotient = (quotientMag) => Math.max(
                a.noiseMag,
                quotientMag === -Infinity || b.noiseMag === -Infinity ? -Infinity : quotientMag + b.noiseMag
            );
            const nearUpperEdge = (distance, quotientMag) => {
                const noise = noiseForQuotient(quotientMag);
                if (!Number.isFinite(noise) || !divisorIsReliable) {
                    return false;
                }
                const tolerancePower = BigInt(Math.floor(noise + edgeMargin)) + 1n;
                // 容差至少比除数低两个数量级，以免把正常余数吸附为零。
                if (tolerancePower > magB - 2n) {
                    return false;
                }

                return MathPlus._modSign([...distance, [-1n, tolerancePower]]) < 0n;
            };

            if (magDiff < 0n) {
                // 此时商只可能是 0 或 -1；直接保留尾量，避免按巨大的指数差对齐。
                if (oppositeSigns) {
                    if (nearUpperEdge([[absA, powerA]], 0)) {
                        return new BigNumber(0n, {acc});
                    }
                    return MathPlus._modWithTail(b.mantissa, b.power, a.mantissa, a.power, acc, noiseForQuotient(0));
                }
                if (nearUpperEdge([[absB, powerB], [-absA, powerA]], 0)) {
                    return new BigNumber(0n, {acc});
                }
                return new BigNumber(a, {acc});
            }

            const power = Math.min(a.power, b.power);
            const shiftA = powerA - BigInt(power);
            const shiftB = powerB - BigInt(power);
            // 数量级较小的被除数已提前处理；仅在 shiftB > 0 时对齐除数，位数最多为 lenA。
            const divisor = shiftB === 0n ? absB : absB * BigNumber.pow10(Number(shiftB));
            let remainder;
            let quotientMag = -Infinity;

            if (shiftA > 0n) {
                remainder = MathPlus._modScale(absA, shiftA, divisor);
                if (b.noiseMag !== -Infinity && remainder !== 0n) {
                    // 仅在传播除数噪声时精确确定商的数量级，无需构造完整商。
                    let mag = magDiff;
                    if (MathPlus._modSign([[absA, powerA], [-absB, powerB + mag]]) < 0n) {
                        mag--;
                    }
                    if (oppositeSigns && MathPlus._modSign([
                        [absA, powerA], [-absB, powerB + mag + 1n], [absB, powerB]
                    ]) > 0n) {
                        mag++;
                    }
                    quotientMag = mag < 0n ? -Infinity : Number(mag);
                }
            } else {
                remainder = absA % divisor;
                if (b.noiseMag !== -Infinity && remainder !== 0n) {
                    const quotient = absA / divisor + (oppositeSigns ? 1n : 0n);
                    quotientMag = quotient === 0n ? -Infinity : BigNumber.decimalLengthBigInt(quotient) - 1;
                }
            }

            if (remainder === 0n) {
                return new BigNumber(0n, {acc});
            }
            const magnitude = oppositeSigns ? divisor - remainder : remainder;
            if (nearUpperEdge([[divisor - magnitude, BigInt(power)]], Math.max(0, quotientMag))) {
                return new BigNumber(0n, {acc});
            }

            return new BigNumber(b.isNegative() ? -magnitude : magnitude, {
                pow: power,
                acc,
                noiseMag: noiseForQuotient(quotientMag)
            });
        }

        /**
         * 用模快速幂计算缩放后的余数，避免展开十进制幂。
         * @private
         * @param {bigint} mantissa - 待缩放的尾数。
         * @param {bigint} shift - 非负十进制指数。
         * @param {bigint} modulus - 正整数模数。
         * @returns {bigint} 缩放后的余数。
         */
        static _modScale(mantissa, shift, modulus) {
            let result = mantissa % modulus;
            let base = 10n % modulus;
            while (shift > 0n && result !== 0n) {
                if ((shift & 1n) !== 0n) {
                    result = (result * base) % modulus;
                }
                shift >>= 1n;
                base = (base * base) % modulus;
            }
            return result;
        }

        /**
         * 比较至多四个十进制项的和与零，只对齐数量级接近的项。
         * @private
         * @param {Array<[bigint, bigint]>} terms - 各项的尾数和十进制指数。
         * @returns {bigint} 和的符号，为 -1n、0n 或 1n。
         */
        static _modSign(terms) {
            let remaining = terms
                .filter(([mantissa]) => mantissa !== 0n)
                .map(([mantissa, power]) => [mantissa, power, power + BigInt(BigNumber.decimalLengthBigInt(mantissa) - 1)]);

            while (remaining.length > 1) {
                remaining.sort((a, b) => a[2] === b[2] ? 0 : a[2] > b[2] ? -1 : 1);
                const [a, b] = remaining;
                if (a[2] - b[2] >= 2n) {
                    return a[0] < 0n ? -1n : 1n;
                }
                const power = a[1] < b[1] ? a[1] : b[1];
                const sum = a[0] * BigNumber.pow10(Number(a[1] - power)) +
                    b[0] * BigNumber.pow10(Number(b[1] - power));
                remaining = remaining.slice(2);
                if (sum !== 0n) {
                    remaining.push([sum, power, power + BigInt(BigNumber.decimalLengthBigInt(sum) - 1)]);
                }
            }

            const mantissa = remaining[0]?.[0] ?? 0n;
            return mantissa < 0n ? -1n : mantissa > 0n ? 1n : 0n;
        }

        /**
         * 将整数残差与小数尾合并，在返回时统一舍入。
         * @private
         * @param {bigint} mantissa - 整数残差的尾数。
         * @param {number} power - 整数残差的十进制指数。
         * @param {bigint} tail - 小数尾的尾数。
         * @param {number} tailPower - 小数尾的十进制指数。
         * @param {number} acc - 结果精度。
         * @param {number} noiseMag - 已传播的噪声量级上界。
         * @returns {BigNumber} 合并后的实数余数。
         */
        static _modWithTail(mantissa, power, tail, tailPower, acc, noiseMag) {
            if (mantissa === 0n) {
                return new BigNumber(tail, {acc, pow: tailPower, noiseMag});
            }

            if (tail !== 0n) {
                const commonPower = Math.min(power, tailPower);
                const gap = BigInt(power) - BigInt(tailPower);
                const digits = BigNumber.decimalLengthBigInt(mantissa);
                const tailDigits = BigNumber.decimalLengthBigInt(tail);

                if (gap <= BigInt(acc + tailDigits + 1)) {
                    mantissa = mantissa * BigNumber.pow10(power - commonPower) +
                        tail * BigNumber.pow10(tailPower - commonPower);
                    power = commonPower;
                } else {
                    noiseMag = Math.max(noiseMag, tailPower + tailDigits - 1);
                    if (digits > acc) {
                        const unit = BigNumber.pow10(digits - acc);
                        const remainder = mantissa % unit;
                        // 极小尾项只会改变恰好落在舍入中点时的取舍方向。
                        if (remainder * 2n === unit || remainder * 2n === -unit) {
                            mantissa += tail < 0n ? -1n : 1n;
                        }
                    }
                }
            }

            return new BigNumber(mantissa, {acc, pow: power, noiseMag});
        }

        /**
         * 按 `a - b * floor(a / b)` 取模，复数的商按实部和虚部分别向下取整。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 被除数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 非零除数。
         * @returns {ComplexNumber} a mod b。
         * @throws {Error} b 为零时抛出。
         * @throws {RangeError} 复数除数的分量指数差超过上限时抛出。
         */
        static mod(a, b) {
            const numberA = MathPlus._arithmeticInput(a);
            const numberB = MathPlus._arithmeticInput(b);
            if (numberB.isZero()) {
                throw new Error('[MathPlus] Modulo by zero error.');
            }

            const resultAcc = Math.min(numberA.acc, numberB.acc);
            if (numberA instanceof BigNumber && numberB instanceof BigNumber) {
                return new ComplexNumber(MathPlus._realMod(numberA, numberB, resultAcc));
            }
            if (numberA.isZero()) {
                return new ComplexNumber(0n, {acc: resultAcc});
            }

            const inputA = numberA instanceof ComplexNumber ? numberA : new ComplexNumber(numberA);
            const inputB = numberB instanceof ComplexNumber ? numberB : new ComplexNumber(numberB);

            if (inputB.onlyReal) {
                const resultRe = MathPlus._realMod(inputA.re, inputB.re, resultAcc);
                const resultIm = MathPlus._realMod(inputA.im, inputB.re, resultAcc);
                return new ComplexNumber([resultRe, resultIm]);
            }
            if (inputB.re.isZero()) {
                const negativeRe = MathPlus.oppositeNumber(inputA.re);
                const resultRe = MathPlus.oppositeNumber(MathPlus._realMod(negativeRe, inputB.im, resultAcc));
                const resultIm = MathPlus._realMod(inputA.im, inputB.im, resultAcc);
                return new ComplexNumber([resultRe, resultIm]);
            }

            const power = Math.min(inputB.re.power, inputB.im.power);
            const spread = BigInt(Math.max(inputB.re.power, inputB.im.power)) - BigInt(power);
            if (spread > 2n * BigInt(CalcConfig.MAX_INPUT_EXPONENT)) {
                throw new RangeError('[MathPlus] mathematical error: Modulo inputs are too extreme to compute safely.');
            }

            const br = inputB.re.mantissa * BigNumber.pow10(inputB.re.power - power);
            const bi = inputB.im.mantissa * BigNumber.pow10(inputB.im.power - power);
            const norm = br * br + bi * bi;
            // norm 是高斯整数除数的整倍数，约简两个整数分量不改变余数。
            const split = (part) => {
                if (part.isZero()) {
                    return [0n, 0n];
                }
                const shift = BigInt(part.power) - BigInt(power);
                if (shift >= 0n) {
                    return [MathPlus._modScale(part.mantissa, shift, norm), 0n];
                }
                if (-shift >= BigInt(BigNumber.decimalLengthBigInt(part.mantissa))) {
                    return [0n, part.mantissa];
                }
                const scale = BigNumber.pow10(Number(-shift));
                return [(part.mantissa / scale) % norm, part.mantissa % scale];
            };
            const [ar, tailRe] = split(inputA.re);
            const [ai, tailIm] = split(inputA.im);

            const magB = Math.max(BigNumber.getMag(inputB.re), BigNumber.getMag(inputB.im));
            const divisorNoise = Math.max(inputB.re.noiseMag, inputB.im.noiseMag);
            const margin = Public.noiseMargin(resultAcc);
            // 实商和虚商的投影方向不同。按各自权重传播噪声，保留另一方向的精确小量。
            const projectedNoise = (part, weight) => {
                const scale = BigNumber.getMag(weight) - power;
                return Math.max(
                    part.noiseMag + scale,
                    BigNumber.getMag(part) + Math.max(weight.noiseMag - power, scale + (divisorNoise - magB))
                );
            };

            let corrected = false;
            // 在模数约简后的整数部分上计算商，并计入两分量的小数尾。
            const floorQuotient = (intNumerator, factorRe, factorIm, noise) => {
                const fraction = (intNumerator % norm + norm) % norm;
                const quotient = (intNumerator - fraction) / norm;
                // 两个小数尾的加权和的绝对值小于 |br| + |bi|，而该和不超过 norm。
                // 精确比较余量与两个取整边界，修正整数部分求得的商。
                const tails = [
                    [tailRe * factorRe, BigInt(inputA.re.power)],
                    [tailIm * factorIm, BigInt(inputA.im.power)]
                ];
                let offset = 0n;
                if (MathPlus._modSign([[fraction, BigInt(power)], ...tails]) < 0n) {
                    offset = -1n;
                } else if (MathPlus._modSign([[fraction - norm, BigInt(power)], ...tails]) >= 0n) {
                    offset = 1n;
                }
                // 与实数取模相同，容差至少比商的一个单位低两个数量级，且须有运算噪声依据。
                if (Number.isFinite(noise) && divisorNoise + margin < magB) {
                    const tolerancePower = BigInt(Math.floor(noise + Math.min(2, margin))) + 1n;
                    const upper = fraction - (offset + 1n) * norm;
                    if (tolerancePower <= BigInt(power) + BigInt(BigNumber.decimalLengthBigInt(norm) - 3) &&
                        MathPlus._modSign([[upper, BigInt(power)], ...tails, [1n, tolerancePower]]) > 0n) {
                        corrected = true;
                        offset++;
                    }
                }
                return quotient + offset;
            };

            const qr = floorQuotient(ar * br + ai * bi, br, bi,
                Math.max(projectedNoise(inputA.re, inputB.re), projectedNoise(inputA.im, inputB.im)));
            const qi = floorQuotient(ai * br - ar * bi, -bi, br,
                Math.max(projectedNoise(inputA.re, inputB.im), projectedNoise(inputA.im, inputB.re)));
            const magA = Math.max(BigNumber.getMag(inputA.re), BigNumber.getMag(inputA.im));

            // 若被除数已经过约简，约简后的零商仍可能对应原商非零。
            const hasQuotient = magA >= magB || qr !== 0n || qi !== 0n;
            const scaledNoise = !hasQuotient || divisorNoise === -Infinity
                                ? -Infinity
                                : divisorNoise + Math.max(0, magA - magB + 2);
            const resultRe = MathPlus._modWithTail(
                ar - qr * br + qi * bi, power, tailRe, inputA.re.power,
                resultAcc, Math.max(inputA.re.noiseMag, scaledNoise)
            );
            const resultIm = MathPlus._modWithTail(
                ai - qr * bi - qi * br, power, tailIm, inputA.im.power,
                resultAcc, Math.max(inputA.im.noiseMag, scaledNoise)
            );

            const result = new ComplexNumber([resultRe, resultIm]);
            return corrected ? Public.cleanNoise(result) : result;
        }

        /**
         * 计算 a 的 b 次方 (a^b)。
         * - 该函数能够处理实数和复数作为底数和指数。
         * - 核心原理：a^b = exp(b * ln(a))。
         * - 对于复数 z = r(cosθ + isinθ), z^b = r^b * (cos(bθ) + isin(bθ))。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 实数或复数底数；负实数配非整数
         *   实指数时，若能识别出约分后分母为奇数的有理数 p/q，则返回实数幂，符号由 p 的奇偶性决定。
         *   其余非整数指数按复对数主值求幂，零底数仅允许正实指数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 实数或复数指数；整数指数优先走
         *   整数幂路径。有限小数按精确分数处理，也可在舍入误差或原生 number 精度范围内识别简单分数。
         * @returns {ComplexNumber} 代表 a^b 结果的 ComplexNumber 实例。
         * @throws {Error} 如果出现数学上未定义的情况 (例如 0^0)。
         * @throws {Error} 如果结果的位数估算值过大，可能导致内存溢出。
         * @throws {Error} 如果底数为零且指数为负。
         */
        static pow(a, b) {
            /**
             * (内部辅助函数) 估算 BigInt 的以 10 为底的对数值。
             * @private
             * @param {bigint} bi - 正 BigInt。
             * @returns {number} log10(bi) 的浮点近似值。
             */
            function _estimateLog10BigInt(bi) {
                if (bi <= 0n) {
                    return -Infinity;
                }
                const hex = bi.toString(16);
                const len = hex.length;
                const headLen = Math.min(len, 13);
                const head = parseInt(hex.slice(0, headLen), 16);
                return Math.log10(head) + (len - headLen) * Math.log10(16);
            }

            /**
             * (内部辅助函数) 估算底数 a 的对数尺度信息。
             * 当 ||a| - 1| <= 10^-5 时改用 |log10(1 ± δ)| ≈ δ / ln 10，避免双精度精度丢失和下溢。
             * @private
             * @param {BigNumber} reA - 实数底数（保证非零且模不为 1）。
             * @returns {{isGreaterThanOne: boolean, log10Log10A: number}}
             */
            function _estimateBaseLog10Info(reA) {
                const absMantissa = reA.mantissa < 0n ? -reA.mantissa : reA.mantissa;
                const absA = new BigNumber([reA.power, absMantissa, reA.acc]);
                const magA = BigNumber.getMag(absA);
                // 调用前已排除 |a| === 1 及 |a| === 10^p，因此 magA >= 0 恒等价于 |a| > 1，magA < 0 恒等价于 |a| < 1
                const isGreaterThanOne = magA >= 0;

                if (magA === 0 || magA === -1) {
                    const one = new BigNumber([0, 1n, absA.acc]);
                    const delta = MathPlus.minus(absA, one).re;

                    // 切换阈值设为 getMag(delta) <= -6（即 |delta| <= 10^-5），进一步压低泰勒截断误差
                    if (!delta.isZero() && BigNumber.getMag(delta) <= -6) {
                        const absDeltaMantissa = delta.mantissa < 0n ? -delta.mantissa : delta.mantissa;
                        const log10Delta = _estimateLog10BigInt(absDeltaMantissa) + delta.power;
                        const log10Log10A = log10Delta - Math.log10(Math.LN10);
                        return {isGreaterThanOne, log10Log10A};
                    }
                }

                const log10AbsA = _estimateLog10BigInt(absMantissa) + reA.power;
                const log10Log10A = Math.log10(Math.abs(log10AbsA));
                return {isGreaterThanOne, log10Log10A};
            }

            /**
             * (内部辅助函数) 估算 a^b 结果的十进制位数，其中 a 和 b 都是 BigInt。
             * 用于在执行原生 BigInt 乘方运算前进行位数检查。
             *
             * @private
             * @param {bigint} a - 底数，一个 BigInt。
             * @param {bigint} b - 指数，一个正的 BigInt。
             * @returns {number} a^b 结果位数的估算值。
             */
            function _estimateDigitCount(a, b) {
                if (a < 0n) {
                    a = -a;
                }
                if (a === 0n || a === 1n || b === 0n) {
                    return 1;
                }

                const log10a = _estimateLog10BigInt(a);
                const bAsNumber = Number(b);
                const log10Result = bAsNumber * log10a;

                return Math.floor(log10Result) + 1;
            }

            /**
             * 快速幂运算
             * 使用 MathPlus 的乘法逻辑来计算 base^exponent (base 为完整数值实例，如 BigNumber/ComplexNumber)
             * 目的：在计算超大结果或多步运算时，每步乘法自动规范化，只保留需要的保护有效位数以避免内存溢出与指数爆炸。
             * @param {BigNumber|ComplexNumber|bigint} base - 底数
             * @param {bigint} exponent - 非负整数指数
             * @param {number} workAcc - 包含保护位的内部工作精度
             * @returns {ComplexNumber} 结果 (ComplexNumber 实例)
             */
            function fastPow(base, exponent, workAcc) {
                if (exponent === 0n) {
                    return new ComplexNumber([0, 1n, workAcc]);
                }

                let b = MathPlus._complexInput(base, workAcc);
                const innerAcc = b.acc;
                let result = new ComplexNumber([0, 1n, innerAcc]);

                // 二进制平方-乘：指数每次减半，只在当前二进制位为 1 时乘入结果。
                while (exponent > 0n) {
                    if ((exponent & 1n) === 1n) {
                        result = MathPlus.times(result, b);
                    }

                    if (exponent > 1n) {
                        b = MathPlus.times(b, b);
                    }

                    exponent >>= 1n;
                }

                return result;
            }

            /**
             * 识别正小数指数的奇分母约分形式；精确小数直接约分，有噪声时检查连分数收敛分数。
             * @param {BigNumber} exponent - 正的非整数指数
             * @param {number} noiseMag - 允许的舍入误差量级
             * @returns {{numerator: bigint, denominator?: bigint}|undefined} 奇分母分数；精确小数无需重算分母
             */
            function oddDenominatorFraction(exponent, noiseMag) {
                /** @type {ExactRatio|undefined} */
                const ratio = exponent[BigNumber._ratio];
                const scale = -exponent.power;
                const shift = BigInt(scale);
                const numerator = exponent.mantissa >> shift;
                if (!ratio && numerator !== 0n && (numerator << shift) === exponent.mantissa) {
                    // 10^scale = 2^scale × 5^scale；移除全部因子 2 后，剩余的约分不影响分子的奇偶性。
                    return {numerator};
                }
                if (noiseMag === -Infinity) {
                    return;
                }

                // 只考虑分母长度远小于可靠小数位数的分数，避免把无理数的高阶近似当成实根。
                const denominatorDigits = Math.min(exponent.acc, Math.ceil((-noiseMag - 1) / 3));
                const noiseShift = noiseMag - exponent.power;
                if (denominatorDigits < 1 || BigNumber.getMag(exponent) < -denominatorDigits - 1 ||
                    (!ratio && noiseShift < -denominatorDigits - 1)) {
                    return;
                }
                const limit = BigNumber.pow10(denominatorDigits);
                const decimalDenominator = BigNumber.pow10(scale);
                const tolerance = 5n * BigNumber.pow10(Math.max(0, noiseShift));
                const errorScale = BigNumber.pow10(Math.max(0, -noiseShift));
                // 有原始分数时只接受精确约分，仍沿用原精度的分母上限。
                let a = ratio?.p ?? exponent.mantissa, b = ratio?.q ?? decimalDenominator;
                let p0 = 0n, p1 = 1n, q0 = 1n, q1 = 0n;
                while (b !== 0n) {
                    const integerPart = a / b;
                    const p = integerPart * p1 + p0;
                    const q = integerPart * q1 + q0;
                    if (q > limit || q ** 3n * tolerance >= decimalDenominator * errorScale) {
                        return;
                    }
                    // 辗转相除的余数恰为当前收敛分数的交叉乘积误差绝对值。
                    const remainder = a - integerPart * b;
                    if (remainder === 0n || (!ratio && remainder * errorScale <= tolerance * q)) {
                        // 接受第一个匹配的分数；偶分母和整数仍走通常的小数幂路径。
                        return q > 1n && (q & 1n) === 1n ? {numerator: p, denominator: q} : undefined;
                    }
                    [a, b] = [b, remainder];
                    [p0, p1, q0, q1] = [p1, p, q1, q];
                }
            }

            // 零底数要求判定指数的正负与零。非零底数只清除虚部残差，
            // 避免将仍可分辨的实指数当成零，丢失负底数幂的相位。
            const inputA = Public.cleanNoise(MathPlus._complexInput(a));
            const exponent = MathPlus._complexInput(b);
            const inputB = inputA.isZero() ? Public.cleanNoise(exponent) : Public.realInputCorrect(exponent);
            const resultAcc = Math.min(inputA.acc, inputB.acc);

            if (!inputB.onlyReal && inputA.onlyReal) {
                const instanceE = BigNumber.approximateConstant(CalcConfig.constants.e, inputA.re.acc);
                if (
                    inputA.re.power === instanceE.power &&
                    inputA.re.mantissa === instanceE.mantissa &&
                    inputA.re.noiseMag <= instanceE.noiseMag
                ) {
                    // e 的复数幂由 exp 专用实现计算，避免经通用 ln/pow 路径损失精度。
                    return MathPlus.exp(inputB);
                }
            }

            // --- 分支 1: 底数、指数都是纯实数 ---
            if (inputA.onlyReal && inputB.onlyReal) {
                const reA = inputA.re;
                const reB = inputB.re;

                if (reB.isZero()) {
                    if (reA.isZero()) {
                        throw new Error('[MathPlus] mathematical error: 0^0 is undefined.');
                    }
                    return new ComplexNumber([0, 1n, resultAcc]);
                }

                if (reA.isZero()) {
                    if (reB.isNegative()) {
                        throw new Error('[MathPlus] mathematical error: 0 to a negative power is undefined.');
                    }
                    return new ComplexNumber([0, 0n, resultAcc]);
                }

                // 快路径计算名义值，再用 a^b 对底数和指数的变化率传播噪声。
                const withInputNoise = (result) => {
                    if (result.isZero() || (reA.noiseMag === -Infinity && reB.noiseMag === -Infinity)) {
                        return result;
                    }

                    const part = result.onlyReal ? result.re : result.im;
                    const resultMag = BigNumber.getMag(part);

                    let baseNoise = -Infinity;
                    if (reA.noiseMag !== -Infinity) {
                        const absMantissaA = reA.isNegative() ? -reA.mantissa : reA.mantissa;
                        const absMantissaB = reB.isNegative() ? -reB.mantissa : reB.mantissa;
                        const logRatio = (reB.power - reA.power) +
                            (_estimateLog10BigInt(absMantissaB) - _estimateLog10BigInt(absMantissaA));
                        baseNoise = reA.noiseMag + resultMag + Math.ceil(logRatio);
                    }

                    let exponentNoise = -Infinity;
                    if (reB.noiseMag !== -Infinity) {
                        const unitBase = reA.power === 0 && (reA.mantissa === 1n || reA.mantissa === -1n);
                        const logDerivative = unitBase ? -Infinity
                                                       : _estimateBaseLog10Info(reA).log10Log10A + Math.log10(Math.LN10);
                        exponentNoise = reB.noiseMag + resultMag + Math.ceil(logDerivative);
                        if (reA.isNegative()) {
                            // 快路径的结果在坐标轴上，相位变化仅以二阶影响该分量。
                            // |1 - cos(πδ)| ≤ π²δ²/2 < 10δ²。
                            const phaseNoise = resultMag + 2 * reB.noiseMag + 1;
                            exponentNoise = Math.max(exponentNoise, phaseNoise);
                        }
                    }

                    const noiseMag = Math.max(part.noiseMag, baseNoise, exponentNoise);
                    if (noiseMag === part.noiseMag) {
                        return result;
                    }

                    return new ComplexNumber(result, {
                        noiseMag: result.onlyReal ? [noiseMag, undefined] : [undefined, noiseMag]
                    });
                };

                // 特判底数为 1：1^b 恒为 1，近似底数仍有噪声。
                if (reA.mantissa === 1n && reA.power === 0) {
                    return withInputNoise(new ComplexNumber([0, 1n, resultAcc]));
                }

                // --- 路径 1.1: 指数 b 是整数 ---
                if (reB.power >= 0) {
                    const LOG10_MAX_SAFE_INTEGER = Math.log10(Number.MAX_SAFE_INTEGER);

                    // 1. 前置 O(1) 特殊底数判断：特判 (-1)^n，凭指数奇偶性 O(1) 判定，杜绝大指数展开与卡死。
                    if (reA.mantissa === -1n && reA.power === 0) {
                        const isEven = reB.power > 0 || (reB.mantissa & 1n) === 0n;
                        return withInputNoise(new ComplexNumber([0, isEven ? 1n : -1n, resultAcc]));
                    }

                    const isExponentNegative = reB.isNegative();
                    const absB = isExponentNegative ? MathPlus.oppositeNumber(reB) : reB;
                    const isBEven = absB.power > 0 || (absB.mantissa & 1n) === 0n;
                    const log10B = _estimateLog10BigInt(absB.mantissa) + absB.power;

                    // 2. 特判 ±10^p (absMantissa === 1n)：走 O(1) 指数乘法，完全规避幂运算迭代。
                    const absMantissaA = reA.mantissa < 0n ? -reA.mantissa : reA.mantissa;
                    if (absMantissaA === 1n) {
                        const sign = reA.mantissa < 0n ? (isBEven ? 1n : -1n) : 1n;
                        const p = reA.power;
                        const log10FinalPower = Math.log10(Math.abs(p)) + log10B;
                        const isFinalPowerPositive = (p > 0) !== isExponentNegative;

                        if (log10B > LOG10_MAX_SAFE_INTEGER || log10FinalPower > LOG10_MAX_SAFE_INTEGER) {
                            if (isFinalPowerPositive) {
                                throw new Error('[MathPlus] mathematical error: Result of power is too large to compute safely.');
                            } else {
                                return new ComplexNumber([0, 0n, resultAcc]);
                            }
                        }

                        const realB = absB.power === 0 ? absB.mantissa : absB.mantissa * BigNumber.pow10(absB.power);
                        const signedB = isExponentNegative ? -realB : realB;
                        const finalPowerBigInt = BigInt(p) * signedB;

                        if (finalPowerBigInt > BigInt(Number.MAX_SAFE_INTEGER)) {
                            throw new Error('[MathPlus] mathematical error: Result of power is too large to compute safely.');
                        }
                        if (finalPowerBigInt < BigInt(Number.MIN_SAFE_INTEGER)) {
                            return new ComplexNumber([0, 0n, resultAcc]);
                        }

                        return withInputNoise(new ComplexNumber([0, sign, resultAcc], {pow: Number(finalPowerBigInt)}));
                    }

                    // 3. 用对数尺度整体预估最终数量级：log10(|b| * |log10|a||) = log10|b| + log10|log10|a||
                    // 在不展开 BigNumber.pow10(absB.power) 的前提下完成溢出/下溢判断。
                    const baseInfo = _estimateBaseLog10Info(reA);
                    const log10FinalMag = log10B + baseInfo.log10Log10A;
                    const willOverflow = baseInfo.isGreaterThanOne !== isExponentNegative;

                    if (log10FinalMag > LOG10_MAX_SAFE_INTEGER) {
                        if (willOverflow) {
                            throw new Error('[MathPlus] mathematical error: Result of power is too large to compute safely.');
                        } else {
                            return new ComplexNumber([0, 0n, resultAcc]);
                        }
                    }

                    // 4. 按指数规模动态分配保护位：Math.ceil(log10B) + 10
                    const guardDigits = Math.max(10, Math.ceil(log10B) + 10);
                    const workAcc = resultAcc + guardDigits;

                    try {
                        const realB = absB.power === 0 ? absB.mantissa : absB.mantissa * BigNumber.pow10(absB.power);

                        // 5. 将完整 reA 交给 fastPow：仅当原生 BigInt 幂位数小于阈值且指数安全时走原生幂
                        let canUseNativeBigInt = false;
                        let resultPowerBigInt = 0n;
                        if (absB.power <= 16 && realB <= BigInt(Number.MAX_SAFE_INTEGER)) {
                            resultPowerBigInt = BigInt(reA.power) * realB;
                            if (
                                resultPowerBigInt >= BigInt(Number.MIN_SAFE_INTEGER) &&
                                resultPowerBigInt <= BigInt(Number.MAX_SAFE_INTEGER)
                            ) {
                                const orderOfMagnitude = _estimateDigitCount(reA.mantissa, realB);
                                if (orderOfMagnitude < CalcConfig.CRITICAL_MAGNITUDE_FAST_EXP) {
                                    canUseNativeBigInt = true;
                                }
                            }
                        }

                        let result;
                        if (canUseNativeBigInt) {
                            const resultMantissa = reA.mantissa ** realB;
                            result = new ComplexNumber(resultMantissa, {
                                pow: Number(resultPowerBigInt),
                                acc: workAcc
                            });
                        } else {
                            result = fastPow(reA, realB, workAcc);
                        }

                        // 6. 负指数在高精度中间态取倒数后再统一舍入到 resultAcc，避免双次舍入误差
                        if (isExponentNegative) {
                            result = MathPlus.divide([0, 1n, workAcc], result);
                        }
                        return withInputNoise(MathPlus._complexInput(result, resultAcc));
                    } catch (err) {
                        if (
                            err &&
                            err.message &&
                            (err.message.includes('Power too large or too small') ||
                                err.message.includes('too large to compute safely'))
                        ) {
                            if (willOverflow) {
                                throw new Error('[MathPlus] mathematical error: Result of power is too large to compute safely.');
                            } else {
                                return new ComplexNumber([0, 0n, resultAcc]);
                            }
                        }
                        throw err;
                    }
                }

                // --- 路径 1.2: 底数 a > 0, 指数 b 是小数 ---
                if (reA.isPositive()) {
                    // 正底数小数幂采用 a^b = exp(b·ln(a))，平方根走专用牛顿迭代。
                    if (reB.power === -1 && reB.mantissa === 5n) {
                        return withInputNoise(MathPlus.sqrt(reA));
                    }
                    return MathPlus.exp(
                        MathPlus.times(MathPlus.ln(reA), reB)
                    );
                }

                // --- 路径 1.3: 底数 a < 0, 指数 b 是小数 ---
                let isExponentNegative = false;
                let absB = reB;
                if (reB.isNegative()) {
                    isExponentNegative = true;
                    absB = MathPlus.oppositeNumber(reB);
                }

                // 原生 number 无法保留 2/3 等分数的精确值，按双精度的有效位数检查。
                const noiseMag = typeof b === 'number' ? Math.max(absB.noiseMag, BigNumber.getMag(absB) - 15) :
                                 absB.noiseMag;
                const fraction = oddDenominatorFraction(absB, noiseMag);
                if (fraction) {
                    const workAcc = resultAcc + 10;
                    const numerator = isExponentNegative ? -fraction.numerator : fraction.numerator;
                    const workExponent = fraction.denominator === undefined ? new BigNumber(reB, {acc: workAcc}) : MathPlus.realDivide(
                        new BigNumber(numerator, {acc: workAcc}),
                        new BigNumber(fraction.denominator, {acc: workAcc})
                    );
                    const absBase = MathPlus._complexInput(MathPlus.oppositeNumber(reA), workAcc);
                    const magnitude = MathPlus.pow(absBase, workExponent);
                    const result = (numerator & 1n) === 1n ? MathPlus.oppositeNumber(magnitude) : magnitude;
                    return withInputNoise(MathPlus._complexInput(result, resultAcc));
                }

                let result = MathPlus.pow(MathPlus.oppositeNumber(inputA), absB);
                // 无实根时取复数主值。
                if (absB.power === -1 && absB.mantissa === 5n) {
                    // 负实数的 0.5 次幂走纯虚数分支，保持与主值方根解析连续并规避通用复数幂误差。
                    const zero = new BigNumber([0, 0n, resultAcc]);
                    result = withInputNoise(new ComplexNumber([zero, result.re]));
                } else {
                    const angle = MathPlus.times(absB, BigNumber.approximateConstant(CalcConfig.constants.pi));
                    result = new ComplexNumber([
                        MathPlus.times(result, MathPlus.cos(angle)).re,
                        MathPlus.times(result, MathPlus.sin(angle)).re
                    ]);
                }

                if (isExponentNegative) {
                    result = MathPlus.divide([0, 1n, resultAcc], result);
                }
                return result;
            }

            // --- 分支 2: 底数是复数, 指数是纯实数 ---
            if (inputB.onlyReal) {
                const reB = inputB.re;
                if (reB.power >= 0) {
                    if (reB.isZero()) {
                        return new ComplexNumber([0, 1n, resultAcc]);
                    }
                    const isNegative = reB.isNegative();
                    const im = inputA.im;
                    if (inputA.re.isZero() && im.power === 0 &&
                        (im.mantissa === 1n || im.mantissa === -1n) &&
                        im.noiseMag === -Infinity && reB.noiseMag === -Infinity) {
                        // ±i 的整数幂以 4 为周期，无需展开超大指数。
                        const residue = reB.power >= 2 ? 0n :
                                        (reB.mantissa * (reB.power === 0 ? 1n : 10n)) & 3n;
                        return fastPow(inputA, residue, resultAcc);
                    }

                    const log10B = _estimateLog10BigInt(isNegative ? -reB.mantissa : reB.mantissa) + reB.power;
                    const mag = Math.max(BigNumber.getMag(inputA.re), BigNumber.getMag(im));
                    // 缩放后估算 log10|a|，避免对原底数直接平方溢出。
                    const scaledLog = (part) => part.isZero() ? -Infinity :
                                                _estimateLog10BigInt(part.isNegative() ? -part.mantissa : part.mantissa) + (part.power - mag);
                    const scaledRe = 10 ** scaledLog(inputA.re);
                    const scaledIm = 10 ** scaledLog(im);
                    const log10Norm = mag + Math.log10(Math.hypot(scaledRe, scaledIm));
                    let normGrows = log10Norm > 0;
                    let log10AbsLog = Math.log10(Math.abs(log10Norm));
                    if (log10B > 16 && Math.abs(log10Norm) <= 1e-5) {
                        // 模长接近 1 时，将较大的分量平方减 1 写成平方差，避免丢失小量。
                        const precision = 2 * inputA.acc + 4;
                        const [major, minor] = scaledRe >= scaledIm ? [inputA.re, im] : [im, inputA.re];
                        const absMajor = new BigNumber(major.isNegative() ? -major.mantissa : major.mantissa,
                            {pow: major.power, acc: precision});
                        const one = new BigNumber(1n, {acc: precision});
                        const scaledMinor = Math.abs(minor.power) <= Number.MAX_SAFE_INTEGER / 2
                                            ? new BigNumber(minor, {acc: precision})
                                            : new BigNumber(0n, {acc: precision});
                        const delta = MathPlus.realPlus(
                            MathPlus.realTimes(MathPlus.realMinus(absMajor, one), MathPlus.realPlus(absMajor, one)),
                            MathPlus.realTimes(scaledMinor, scaledMinor)
                        );
                        normGrows = delta.isPositive();
                        const log10Delta = delta.isZero() ? -Infinity :
                                           _estimateLog10BigInt(delta.isNegative() ? -delta.mantissa : delta.mantissa) +
                                               delta.power;
                        log10AbsLog = log10Delta < -10 ? log10Delta - Math.log10(2 * Math.LN10) :
                                      Math.log10(Math.abs(Math.log1p((normGrows ? 1 : -1) * 10 ** log10Delta)) / (2 * Math.LN10));
                    }

                    const sizeError = '[MathPlus] mathematical error: Result of power is too large to compute safely.';
                    const willOverflow = normGrows !== isNegative;
                    if (log10B + log10AbsLog > Math.log10(Number.MAX_SAFE_INTEGER)) {
                        if (willOverflow) {
                            throw new Error(sizeError);
                        }
                        return new ComplexNumber(0n, {acc: resultAcc});
                    }
                    // 限制平方乘的迭代次数，并让常规精度下的保护位留在十次幂缓存范围内。
                    if (BigNumber.getMag(reB) >= 250) {
                        throw new Error(sizeError);
                    }

                    const workAcc = resultAcc + Math.max(10, Math.ceil(log10B) + 10);
                    const absMantissa = isNegative ? -reB.mantissa : reB.mantissa;
                    const exponent = absMantissa * BigNumber.pow10(reB.power);
                    let base = inputA;
                    try {
                        if (isNegative) {
                            // 先对缩放后的底数取倒数，使中间量级与最终结果同向变化。
                            // 跳过缩放后连平方指数都无法表示的分量，避免次要分量导致整个倒数归零。
                            const minScaledPower = -Math.floor(Number.MAX_SAFE_INTEGER / 2) + workAcc;
                            const scale = (part, minPower) => new BigNumber(
                                part.power - mag < minPower ? 0n : part,
                                {acc: workAcc, pow: -mag}
                            );
                            const scaledBase = new ComplexNumber([
                                scale(inputA.re, minScaledPower), scale(im, minScaledPower)
                            ]);
                            const inverse = MathPlus.divide([0, 1n, workAcc], scaledBase);
                            // 还原量级时也分别处理分量下溢，保留仍可表示的分量。
                            base = new ComplexNumber([
                                scale(inverse.re, -Number.MAX_SAFE_INTEGER), scale(inverse.im, -Number.MAX_SAFE_INTEGER)
                            ]);
                        }
                        const result = fastPow(base, exponent, workAcc);
                        if (reB.noiseMag === -Infinity) {
                            return MathPlus._complexInput(result, resultAcc);
                        }
                        // 指数噪声按 a^b·Log(a) 的模长上界传播。
                        const noise = reB.noiseMag +
                            Math.max(BigNumber.getMag(result.re), BigNumber.getMag(result.im)) +
                            1 + Math.ceil(Math.log10(Math.max(Math.PI, Math.abs(log10Norm) * Math.LN10)));
                        return new ComplexNumber(result, {
                            acc: resultAcc,
                            noiseMag: [Math.max(noise, result.re.noiseMag), Math.max(noise, result.im.noiseMag)]
                        });
                    } catch (err) {
                        if (!err?.message?.includes('Power too large or too small')) {
                            throw err;
                        }
                        if (willOverflow) {
                            throw new Error(sizeError);
                        }
                        return new ComplexNumber(0n, {acc: resultAcc});
                    }
                }

                // 归一化后，精确半整数的尾数以 5 结尾。避免在负实轴附近用半角还原微小分量。
                if (reB.power === -1 && reB.noiseMag === -Infinity && reB.mantissa % 5n === 0n) {
                    if (reB.mantissa === 5n) {
                        return MathPlus.sqrt(MathPlus._complexInput(inputA, resultAcc));
                    }

                    // BigInt 除法向零截断，余下的 ±1/2 对应乘以或除以主平方根。
                    const workAcc = resultAcc + 6;
                    const base = MathPlus._complexInput(inputA, workAcc);
                    const integerPart = [0, reB.mantissa / 10n, Math.max(workAcc, reB.acc)];
                    const integerPower = MathPlus.pow(base, integerPart);
                    const root = MathPlus.sqrt(base);
                    const result = reB.isNegative() ? MathPlus.divide(integerPower, root)
                                                    : MathPlus.times(integerPower, root);
                    return MathPlus._complexInput(result, resultAcc);
                }

                // 复底数、实指数：z^b = |z|^b(cos(b·arg z)+i·sin(b·arg z))。
                const module = MathPlus.pow(MathPlus.abs(inputA), inputB);
                const angle = MathPlus.times(inputB, MathPlus.arg(inputA));
                const cosAngle = MathPlus.cos(angle);
                const sinAngle = MathPlus.sin(angle);

                return new ComplexNumber([
                    MathPlus.times(module, cosAngle).re,
                    MathPlus.times(module, sinAngle).re
                ]);
            }

            // --- 分支 3: 通用情况 (通常是复数指数) ---
            // 通用复数幂由 exp(b·Log(a)) 展开；模为 r^c·e^(-dθ)，辐角为 d·ln(r)+cθ。
            const c = inputB.re;
            const d = inputB.im;
            const r = MathPlus.abs(inputA);
            const angle = MathPlus.arg(inputA);
            const resultAngle = MathPlus.plus(
                MathPlus.times(d, MathPlus.ln(r)),
                MathPlus.times(c, angle)
            );
            const module = MathPlus.times(
                MathPlus.pow(r, c),
                MathPlus.exp(
                    MathPlus.oppositeNumber(MathPlus.times(d, angle))
                )
            );
            const cosAngle = MathPlus.cos(resultAngle);
            const sinAngle = MathPlus.sin(resultAngle);

            return new ComplexNumber([
                MathPlus.times(module, cosAngle).re,
                MathPlus.times(module, sinAngle).re
            ]);
        }

        /**
         * 计算 a 乘以 10 的 b 次方 (a * 10^b)。这常用于处理科学记数法。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 被缩放的实数或复数系数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 以 10 为底的缩放指数；必须能
         *   修正为纯实整数，否则无法作为内部十进制 `power` 使用。
         * @returns {ComplexNumber} 代表 a * 10^b 结果的 ComplexNumber 实例。
         * @example
         * // 1.23 * 10³ -> 1230
         * MathPlus.exponential(1.23, 3);
         */
        static exponential(a, b) {
            const inputA = MathPlus._arithmeticInput(a);
            const inputB = MathPlus._arithmeticInput(b);
            const acc = Math.min(inputA.acc, inputB.acc);
            return MathPlus.times(
                inputA,
                MathPlus.pow([1, 1n, acc], inputB)
            );
        }

        /**
         * 计算 x 的平方根 (√x)，并返回主值。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 被开方数；非负实数走牛顿迭代，
         *   负实数及一般复数按主辐角返回主平方根，输入零精确返回零。
         * @returns {ComplexNumber} 代表 √x 结果的 ComplexNumber 实例。
         */
        static sqrt(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;

            if (input.onlyReal) {
                const re = input.re;
                let useAlternative = false;
                let result;

                if (re.isZero()) {
                    return new ComplexNumber([0, 0n, acc]);
                }

                let isBaseNegative = false;
                let absInput = re;
                if (re.isNegative()) {
                    isBaseNegative = true;
                    absInput = MathPlus.oppositeNumber(re);
                }

                // 十进制指数归约：|x| = scaled * 10^(2k)，使 scaled ∈ [1, 100)
                const mantissaLen = BigNumber.decimalLengthBigInt(absInput.mantissa);
                const sciExpBig = BigInt(absInput.power) + BigInt(mantissaLen - 1);
                const r = Number(sciExpBig & 1n); // r ∈ {0, 1}
                const k = Number((sciExpBig - BigInt(r)) >> 1n);
                const scaledPower = r - mantissaLen + 1;

                const workAcc = acc + 6;
                const scaledNoiseMag = absInput.noiseMag === -Infinity ? -Infinity : absInput.noiseMag - 2 * k;
                const scaledBig = new BigNumber([scaledPower, absInput.mantissa], {
                    acc: workAcc,
                    noiseMag: scaledNoiseMag
                });
                // 原生 Math.sqrt 在 [1, 100) 范围内永远安全且不溢出，提供约 15 位精度的初值
                const lowAccuracyScaled = new BigNumber(scaledBig, {acc: 15});
                const numberRe = Number(lowAccuracyScaled.mantissa) * (10 ** lowAccuracyScaled.power);

                if (!Number.isFinite(numberRe) || numberRe <= 0) {
                    useAlternative = true;
                }

                if (!useAlternative) {
                    result = new BigNumber(Math.sqrt(numberRe), {acc: workAcc});

                    let i = 0;
                    const max = Math.max(20, Math.ceil(Math.log2(workAcc)) + 10);
                    const const_2 = new BigNumber(2n, {acc: workAcc});
                    let difference, mid;
                    let diffMag = Infinity;

                    // 进行牛顿迭代：x_(n+1) = (x_n + scaled/x_n) / 2
                    do {
                        const prevDiffMag = diffMag;
                        mid = result;
                        result = MathPlus._divideApprox(
                            MathPlus.realPlus(mid, MathPlus._divideApprox(scaledBig, mid)),
                            const_2
                        );

                        difference = MathPlus.realMinus(mid, result);
                        diffMag = BigNumber.getMag(difference);
                        i++;

                        if (diffMag <= -(acc + 2) || (diffMag <= -acc && diffMag >= prevDiffMag)) {
                            break;
                        }
                    } while (i < max);

                    if (i >= max && diffMag > -acc) {
                        console.warn(`[MathPlus] Square root (${input.toString()}) calculation takes too long.`);
                        useAlternative = true;
                    }
                }

                // 如果牛顿法收敛异常，则使用 ln/exp 方法作为备用
                // 公式: √x = x^0.5 = e^(0.5 * ln(x))
                if (useAlternative) {
                    result = MathPlus.exp(
                        MathPlus.times(MathPlus.ln(absInput), [-1, 5n, acc])
                    ).re;
                }

                const finalReal = useAlternative
                                  ? result
                                  : new BigNumber(result, {acc: acc, pow: k});

                if (isBaseNegative) {
                    return new ComplexNumber([[0, 0n, acc], finalReal]);
                }
                return new ComplexNumber(finalReal, {acc: acc});
            }

            // 先算较大的分量，再由 2uv = im 求较小分量，避免模长相减及极角接近 π/2 时相消。
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);
            const norm = MathPlus.abs(workInput).re;
            const negativeReal = input.re.isNegative();
            const major = MathPlus.sqrt(MathPlus.divide(
                negativeReal ? MathPlus.minus(norm, workInput.re) : MathPlus.plus(norm, workInput.re),
                [0, 2n, workAcc]
            )).re;
            const minor = MathPlus.divide(workInput.im, MathPlus.times([0, 2n, workAcc], major)).re;

            return new ComplexNumber(negativeReal
                                     ? [input.im.isNegative() ? MathPlus.oppositeNumber(minor) : minor,
                    input.im.isNegative() ? MathPlus.oppositeNumber(major) : major]
                                     : [major, minor], {acc});
        }

        /**
         * 计算立方根；实数及复数均先按十进制指数缩放，再使用牛顿迭代。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 被开方数；纯实数返回保持实数符号的
         *   实立方根，一般复数返回主立方根，二者在负实数上的分支约定不同。
         * @returns {ComplexNumber} 实立方根，或非实输入的主立方根。
         */
        static cbrt(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;

            if (input.onlyReal) {
                const re = input.re;
                let useAlternative = false;
                let result;

                if (re.isZero()) {
                    return new ComplexNumber([0, 0n, acc]);
                }

                let isBaseNegative = false;
                let absInput = re;
                if (re.isNegative()) {
                    isBaseNegative = true;
                    absInput = MathPlus.oppositeNumber(re);
                }

                // 十进制指数归约：|x| = scaled * 10^(3k)，使 scaled ∈ [1, 1000)
                const mantissaLen = BigNumber.decimalLengthBigInt(absInput.mantissa);
                const sciExpBig = BigInt(absInput.power) + BigInt(mantissaLen - 1);
                const r = Number(((sciExpBig % 3n) + 3n) % 3n); // r ∈ {0, 1, 2}
                const k = Number((sciExpBig - BigInt(r)) / 3n);
                const scaledPower = r - mantissaLen + 1;

                const workAcc = acc + 6;
                const scaledNoiseMag = absInput.noiseMag === -Infinity ? -Infinity : absInput.noiseMag - 3 * k;
                const scaledBig = new BigNumber([scaledPower, absInput.mantissa], {
                    acc: workAcc,
                    noiseMag: scaledNoiseMag
                });
                // 原生 Math.cbrt 在 [1, 1000) 范围内永远安全且不溢出，提供约 15 位精度的初值
                const lowAccuracyScaled = new BigNumber(scaledBig, {acc: 15});
                const numberRe = Number(lowAccuracyScaled.mantissa) * (10 ** lowAccuracyScaled.power);

                if (!Number.isFinite(numberRe) || numberRe <= 0) {
                    useAlternative = true;
                }

                if (!useAlternative) {
                    result = new BigNumber(Math.cbrt(numberRe), {acc: workAcc});

                    // 立方根的牛顿迭代：x_(n+1) = (2 * x_n + scaled / x_n²) / 3
                    let i = 0;
                    const max = Math.max(20, Math.ceil(Math.log2(workAcc)) + 10);
                    const const_2 = new BigNumber(2n, {acc: workAcc});
                    const const_3 = new BigNumber(3n, {acc: workAcc});
                    let difference, mid;
                    let diffMag = Infinity;

                    do {
                        const prevDiffMag = diffMag;
                        mid = result;
                        const squareOfMid = MathPlus.realTimes(mid, mid);
                        result = MathPlus._divideApprox(
                            MathPlus.realPlus(
                                MathPlus.realTimes(mid, const_2),
                                MathPlus._divideApprox(scaledBig, squareOfMid)
                            ),
                            const_3
                        );

                        difference = MathPlus.realMinus(mid, result);
                        diffMag = BigNumber.getMag(difference);
                        i++;

                        if (diffMag <= -(acc + 2) || (diffMag <= -acc && diffMag >= prevDiffMag)) {
                            break;
                        }
                    } while (i < max);

                    if (i >= max && diffMag > -acc) {
                        console.warn(`[MathPlus] Cube root (${input.toString()}) calculation takes too long.`);
                        useAlternative = true;
                    }
                }

                // 如果迭代法收敛异常，回退到 pow 备用方法
                if (useAlternative) {
                    const alt = MathPlus.pow(absInput, MathPlus.divide([0, 1n, acc], [0, 3n, acc]));
                    return isBaseNegative ? MathPlus.oppositeNumber(alt) : alt;
                }

                const finalReal = new BigNumber(result, {acc: acc, pow: k});

                if (isBaseNegative) {
                    return new ComplexNumber(MathPlus.oppositeNumber(finalReal));
                }
                return new ComplexNumber(finalReal, {acc: acc});
            }

            // 把最大分量缩放到 [1, 1000)，避免原输入的平方溢出或下溢。
            const workAcc = acc + 6;
            const major = BigNumber.getMag(input.re) >= BigNumber.getMag(input.im) ? input.re : input.im;
            const mantissaLen = BigNumber.decimalLengthBigInt(major.mantissa);
            const sciExpBig = BigInt(major.power) + BigInt(mantissaLen - 1);
            const r = ((sciExpBig % 3n) + 3n) % 3n;
            const k = Number((sciExpBig - r) / 3n);
            const scaled = new ComplexNumber(input, {acc: workAcc, pow: -3 * k});

            const nativePart = (part) => {
                const low = new BigNumber(part, {acc: 15});
                return Number(low.mantissa) * (10 ** low.power);
            };

            const re = nativePart(scaled.re);
            const im = nativePart(scaled.im);
            const radius = Math.cbrt(Math.hypot(re, im));
            // 主辐角的三分之一位于 (-π/3, π/3)；原生三角函数仅提供迭代初值。
            const angle = Math.atan2(im, re) / 3;

            let result = new ComplexNumber([
                new BigNumber(radius * Math.cos(angle), {acc: workAcc}),
                new BigNumber(radius * Math.sin(angle), {acc: workAcc})
            ]);

            const two = [0, 2n, workAcc];
            const three = [0, 3n, workAcc];
            const max = Math.max(20, Math.ceil(Math.log2(workAcc)) + 10);
            let previousDiff = [Infinity, Infinity];

            for (let i = 0; i < max; i++) {
                const mid = result;

                // w_(n+1) = (2w_n + z/w_n²)/3；保留微小分量，避免经极角还原时相消。
                result = MathPlus._divideWith(MathPlus.plus(
                    MathPlus.times(two, mid),
                    MathPlus._divideWith(scaled, MathPlus.times(mid, mid), MathPlus._divideApprox)
                ), three, MathPlus._divideApprox);

                const difference = MathPlus.minus(mid, result);
                const diff = [BigNumber.getMag(difference.re), BigNumber.getMag(difference.im)];
                const mags = [BigNumber.getMag(result.re), BigNumber.getMag(result.im)];

                // 两个分量分别按相对精度收敛；初值虚部下溢为零时仍需继续细化。
                if (diff.every((mag, j) => mag === -Infinity ||
                    mag <= mags[j] - acc - 2 || (mag <= mags[j] - acc && mag >= previousDiff[j]))) {
                    return new ComplexNumber(result, {acc, pow: k});
                }

                previousDiff = diff;
            }

            console.warn(`[MathPlus] Cube root (${input.toString()}) calculation takes too long.`);
            return MathPlus.pow(input, MathPlus.divide([0, 1n, acc], [0, 3n, acc]));
        }

        /**
         * 计算 a 的 b 次方根 (ᵇ√a)。
         * - 该方法通过计算 a 的 1/b 次方来实现，即 `a^(1/b)`。
         * - 它能够自动处理实数和复数作为底数和根指数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 被开方数；可为实数或复数，
         *   返回 `pow(a, 1 / b)` 选定的一个根，负实数开奇次根可得到实根。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 非零根指数；可为复数，
         *   但零会使倒数不存在。需要全部正整数次根时应使用 `RadicalFunctionTools`。
         * @returns {ComplexNumber} 代表选定的 a 的 b 次方根。
         */
        static nroot(a, b) {
            // 与复根分析采用相同的零点判定，避免高次根放大舍入残差。
            const inputA = Public.cleanNoise(MathPlus._arithmeticInput(a));
            const inputB = Public.cleanNoise(MathPlus._arithmeticInput(b));
            const acc = Math.min(inputA.acc, inputB.acc);
            const oneOverB = MathPlus.divide([0, 1n, acc], inputB);
            return MathPlus.pow(inputA, oneOverB);
        }

        /**
         * 计算 e 的 x 次方 (e^x)。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数指数；实部控制模长、
         *   虚部控制旋转。过大的实部可能触发结果规模保护，迭代精度取自输入计算上下文。
         * @returns {ComplexNumber} 代表 e^x 结果的 ComplexNumber 实例。
         * @throws {Error} 如果泰勒级数未能收敛。
         */
        static exp(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            // 级数累加和参数还原保留 6 位保护位，返回时统一舍入到输入精度。
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);

            if (input.onlyReal) {
                const re = workInput.re;

                if (re.isZero()) {
                    return new ComplexNumber([0, 1n, acc]);
                }

                if (re.power >= 0) {
                    return new ComplexNumber(MathPlus.pow(BigNumber.approximateConstant(CalcConfig.constants.e), workInput), {acc: acc});
                }

                // 将 x 拆为整数和小数部分：e^x = e^floor(x) · e^(x-floor(x))。
                let resultMid, iterationMantissa;
                const pow = -re.power;
                if (re.acc < pow) {
                    resultMid = new ComplexNumber([0, 1n, workAcc]);
                    iterationMantissa = re.mantissa;
                } else {
                    const realPower = BigNumber.pow10(-re.power);
                    const intPart = re.mantissa / realPower;
                    resultMid = MathPlus.pow(
                        BigNumber.approximateConstant(CalcConfig.constants.e, workAcc),
                        [0, intPart, workAcc]
                    );
                    iterationMantissa = re.mantissa - intPart * realPower;
                }

                // 先计算更小参数的泰勒级数 e^t = Σ(t^n/n!)，随后取十次幂还原小数部分。
                const iteration = new BigNumber(iterationMantissa, {
                    pow: re.power - 1,
                    acc: workAcc,
                    noiseMag: re.noiseMag - 1
                });

                const max = Math.max(workAcc, CalcConfig.globalCalcAccuracy, 16) + 5;
                const minMag = 0 - workAcc - 1;

                let mid = new BigNumber(1n, {pow: 0, acc: workAcc});
                let result = new BigNumber(0n, {pow: 0, acc: workAcc});
                let i = 1;

                for (; BigNumber.getMag(mid) > minMag && !mid.isZero() && i < max; i++) {
                    result = MathPlus.realPlus(result, mid);
                    mid = MathPlus._divideApprox(
                        MathPlus.realTimes(iteration, mid),
                        new BigNumber(BigInt(i), {pow: 0, acc: workAcc})
                    );
                }

                if (i >= max) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: exp. Input: ${input.toString()}`);
                }

                result = MathPlus._withNoise(result, Math.max(BigNumber.getMag(mid), mid.noiseMag));
                // 组合最终结果：e^x = e^i * e^f
                return new ComplexNumber(MathPlus.times(
                    MathPlus.pow(result, [1, 1n, workAcc]),
                    resultMid
                ), {acc: acc});
            }

            const module = MathPlus.exp(workInput.re);

            // 欧拉公式：e^(a+bi) = e^a(cos b + i·sin b)。
            const cosAngle = MathPlus.cos(workInput.im);
            const sinAngle = MathPlus.sin(workInput.im);

            return new ComplexNumber([
                MathPlus.times(module, cosAngle).re,
                MathPlus.times(module, sinAngle).re
            ], {acc: acc});
        }

        /**
         * 计算 x 的自然对数 (ln(x))。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 非零实数或复数；正实数返回实对数，
         *   负实数与一般复数按主辐角返回主值，零因对数发散而抛错。
         * @returns {ComplexNumber} 代表 ln(x) 结果的 ComplexNumber 实例。
         * @throws {Error} 如果输入为 0，或者内部计算未能收敛。
         */
        static ln(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;
            // 级数累加和参数还原保留 6 位保护位，返回时统一舍入到输入精度。
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);

            if (input.onlyReal && !input.re.isNegative()) {
                const re = workInput.re;

                if (re.isZero()) {
                    throw new Error('[MathPlus] mathematical error: ln(0) is undefined.');
                }
                if (re.power === 0 && re.mantissa === 1n) {
                    return new ComplexNumber([0, 0n, acc]);
                }

                // 先用 10 和 1.2 缩放到 0.9～1.1，再计算 y=(x-1)/(x+1)。
                // ln(x) = 2·(y + y³/3 + y⁵/5 + ...)，最后补回缩放产生的 ln(10) 与 ln(1.2)。
                const const_1_2 = new BigNumber(12n, {pow: -1, acc: workAcc});
                const const_1_1 = new BigNumber(11n, {pow: -1, acc: workAcc});
                const const_0_9 = new BigNumber(9n, {pow: -1, acc: workAcc});
                // 接近 1 时直接展开，避免缩放后相消使合法小对数落入常数量级的底噪。
                const nearOne = MathPlus.realMinus(re, const_1_1).isNegative() && MathPlus.realMinus(re, const_0_9).isPositive();
                const mantissaLen = BigNumber.decimalLengthBigInt(re.mantissa);
                const mantissaChangedBy10 = nearOne ? 0 : mantissaLen + re.power;
                let mid = new BigNumber(re, {pow: -mantissaChangedBy10, acc: workAcc});

                // 将 x 进一步标准化到 [0.9, 1.1) 范围内
                let mantissaChangedBy1_2 = 0;
                let j = 0;
                for (; !(MathPlus.realMinus(mid, const_1_1).isNegative() && MathPlus.realMinus(mid, const_0_9).isPositive()) && j < 14; j++) {
                    mid = MathPlus.realTimes(mid, const_1_2);
                    mantissaChangedBy1_2 -= 1;
                }

                if (j === 14) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: ln. Input: ${input.toString()}`);
                }

                if (nearOne) {
                    mid = MathPlus._divideApprox(
                        MathPlus.realMinus(mid, new BigNumber(1n, {pow: 0, acc: workAcc})),
                        MathPlus.realPlus(mid, new BigNumber(1n, {pow: 0, acc: workAcc}))
                    );
                } else {
                    mid = MathPlus.realPlus(
                        new BigNumber(1n, {pow: 0, acc: workAcc}),
                        MathPlus._divideApprox(
                            new BigNumber(-2n, {pow: 0, acc: workAcc}),
                            MathPlus.realPlus(new BigNumber(1n, {pow: 0, acc: workAcc}), mid)
                        )
                    );
                }

                const squareOfMid = MathPlus.realTimes(mid, mid);
                const max = Math.max(workAcc, CalcConfig.globalCalcAccuracy, 16) * 2 + 5;
                const minMag = BigNumber.getMag(mid) - workAcc - 1;

                let result = new BigNumber(0n, {pow: 0, acc: workAcc});
                let i = 1;

                for (; BigNumber.getMag(mid) > minMag && !mid.isZero() && i < max; i += 2) {
                    result = MathPlus.realPlus(result, mid);
                    mid = MathPlus.realTimes(
                        MathPlus.realTimes(squareOfMid, mid),
                        MathPlus._divideApprox(new BigNumber(BigInt(i), {
                            pow: 0,
                            acc: workAcc
                        }), new BigNumber(BigInt(i + 2), {pow: 0, acc: workAcc}))
                    );
                }

                if (i >= max) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: ln. Input: ${input.toString()}`);
                }

                // 首个省略项以及各范围缩减常量的误差均进入最终噪声。
                result = MathPlus._withNoise(result, Math.max(BigNumber.getMag(mid), mid.noiseMag));
                result = MathPlus.realTimes(new BigNumber(2n, {pow: 0, acc: workAcc}), result);
                result = MathPlus.realPlus(result, MathPlus.realTimes(
                    BigNumber.approximateConstant(CalcConfig.constants.ln_10, workAcc),
                    new BigNumber(BigInt(mantissaChangedBy10), {pow: 0, acc: workAcc})
                ));
                result = MathPlus.realPlus(result, MathPlus.realTimes(
                    BigNumber.approximateConstant(CalcConfig.constants.ln_1_2, workAcc),
                    new BigNumber(BigInt(mantissaChangedBy1_2), {pow: 0, acc: workAcc})
                ));

                return MathPlus._complexInput(result, acc);
            }

            // 复对数主值：Log(z) = ln|z| + i·arg(z)。
            const absValue = MathPlus.abs(workInput);
            const lnAbsValue = MathPlus.ln(absValue);
            const argValue = MathPlus.arg(workInput);
            return new ComplexNumber([lnAbsValue.re, argValue.re], {acc: acc});
        }

        /**
         * 计算 x 的常用对数（以 10 为底的对数，log₁₀(x)）。
         * - 该方法基于对数换底公式：lg(x) = ln(x) / ln(10)。
         * - 它能够自动处理实数和复数输入，因为其依赖的 `ln` 和 `divide` 方法已经具备此能力。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 非零实数或复数；按
         *   `ln(x) / ln(10)` 返回主值，因此负实数的结果包含由主辐角产生的虚部。
         * @returns {ComplexNumber} 代表 lg(x) 结果的 ComplexNumber 实例。
         */
        static lg(x) {
            return MathPlus.divide(MathPlus.ln(x), BigNumber.approximateConstant(CalcConfig.constants.ln_10));
        }

        /**
         * 计算以 a 为底，b 的对数 (logₐ(b))。
         * - 该方法基于对数换底公式：logₐ(b) = ln(b) / ln(a)。
         * - 它能够自动处理实数和复数作为底数和真数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} a - 非零且不为一的对数底；允许复数，
         *   因此结果遵循主复对数的换底分支，而不局限于实数对数域。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} b - 非零真数；允许负实数或复数，
         *   这类输入返回复数主值，零会在计算 `ln(b)` 时抛错。
         * @returns {ComplexNumber} 代表 logₐ(b) 结果的 ComplexNumber 实例。
         * @throws {Error} 如果 a=1，或者 a,b 的某些组合导致 ln(a) 或 ln(b) 未定义（例如 ln(0)）。
         */
        static log(a, b) {
            // 按对数自身的噪声判零，保留接近 1 的合法底数产生的小对数。
            const lnA = Public.zeroCorrect(MathPlus.ln(a));
            return MathPlus.divide(MathPlus.ln(b), lnA);
        }

        /**
         * 利用周期和对称性将角度归约到 [0, π/2]，同时记录符号。
         *
         * @private
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} angle - 以弧度表示的纯实角度；
         *   使用其实部进行周期归约，调用方负责分派非实数输入。
         * @param {'sin'|'cos'} name - 选择需要保留的象限符号规则；只接受 `sin` 或 `cos`。
         * @param {number} [targetAcc] - 不含级数保护位的目标精度，默认使用角度自身精度。
         * @returns {[BigNumber, 1n|-1n]} 二元组：第 0 项是落在 `[0, π/2]` 的纯实弧度值，
         *   第 1 项是依据原角度象限和 `name` 得到的符号乘子；调用方将级数结果乘以该因子复原。
         * @throws {Error} 角度过大而无法保证精度时抛出。
         */
        static _toLessThanHalfPi(angle, name, targetAcc) {
            const input = MathPlus._arithmeticInput(angle);
            angle = input instanceof BigNumber ? input : input.re;
            const acc = angle.acc;

            const typeFactor = name === 'sin' ? 1n : -1n;
            let changeSign = 1n;

            if (angle.isNegative()) {
                angle = MathPlus.oppositeNumber(angle);

                // sin(-x) = -sin(x) -> 变号 (1 * -1)
                // cos(-x) =  cos(x) -> 不变 (-1 * -1 = 1)
                changeSign = -typeFactor;
            }

            const originalAngle = angle;
            let reduced = false;

            const highPrecisionAcc = -CalcConfig.constants.invTwoPi[0];
            const angleMag = BigNumber.getMag(angle);
            if (angleMag >= highPrecisionAcc) {
                throw new Error(`[MathPlus] Input value (${angle.toString()}) is too large.`);
            }

            const highPrecisionRe = new BigNumber(angle, {acc: highPrecisionAcc});
            const highPrecisionTwo = new BigNumber(2n, {acc: highPrecisionAcc});
            const highPrecisionPi = BigNumber.approximateConstant(CalcConfig.constants.pi, highPrecisionAcc);
            const twoPi = MathPlus.realTimes(highPrecisionTwo, highPrecisionPi);
            const inversePeriod = BigNumber.approximateConstant(CalcConfig.constants.invTwoPi, highPrecisionAcc);
            const n = MathPlus.floor(MathPlus.realTimes(highPrecisionRe, inversePeriod));
            angle = highPrecisionRe;
            if (!n.isZero()) {
                reduced = true;
                angle = MathPlus.realMinus(angle, MathPlus.realTimes(n.re, twoPi));
            }

            // invTwoPi 的末位舍入可能令商相差一个周期；在高精度下把残余值校正回 [0, 2π)。
            while (angle.isNegative()) {
                reduced = true;
                angle = MathPlus.realPlus(angle, twoPi);
            }
            while (!MathPlus.realMinus(angle, twoPi).isNegative()) {
                reduced = true;
                angle = MathPlus.realMinus(angle, twoPi);
            }

            // 利用 cos(x) = cos(2π - x)，将 re 从 (π, 2π) 映射到 (0, π)
            if (MathPlus.realMinus(angle, highPrecisionPi).isPositive()) {
                reduced = true;
                angle = MathPlus.realMinus(twoPi, angle);

                // sin(2π - x) = -sin(x) -> 变号
                // cos(2π - x) =  cos(x) -> 不变
                // 逻辑推导：
                // if sin (1):  -1 * 1 * current = -current (变)
                // if cos (-1): -1 * -1 * current = current (不变)
                changeSign = -typeFactor * changeSign;
            }

            // 利用 cos(x) = -cos(π - x)，将 re 从 [π/2, π] 映射到 [0, π/2]
            if (!MathPlus.realMinus(MathPlus.realTimes(angle, highPrecisionTwo), highPrecisionPi).isNegative()) {
                reduced = true;
                angle = MathPlus.realMinus(highPrecisionPi, angle);

                // sin(π - x) = sin(x)  -> 不变
                // cos(π - x) = -cos(x) -> 变号
                // 逻辑推导：
                // if sin (1):  1 * current = current (不变)
                // if cos (-1): -1 * current = -current (变)
                changeSign = typeFactor * changeSign;
            }

            if (reduced) {
                const phase = angle;
                angle = new BigNumber(phase, {acc});
                // 只清理相位误差内的残差，精确大角度的量级不能作为相对判零基准。
                const noiseMag = Math.max(originalAngle.noiseMag, angle.noiseMag, angleMag - highPrecisionAcc);
                const nearZero = BigNumber.getMag(angle) <= noiseMag + 4;

                // 极大角用舍入前的相位噪声估算可用位数，避免把级数保护位算作目标精度。
                // 结果绝对值不超过 1，靠近零点时再按到零点的距离收紧误差要求。
                if (angleMag >= highPrecisionAcc - CalcConfig.MAX_GLOBAL_CALC_ACCURACY) {
                    const distance = name === 'sin' ? phase
                                                    : MathPlus.realMinus(MathPlus.realDivide(highPrecisionPi, highPrecisionTwo), phase);
                    const resultMag = Math.min(-1, BigNumber.getMag(distance));
                    if (nearZero || phase.noiseMag + (targetAcc ?? acc) >= resultMag) {
                        console.warn('[MathPlus] Unexpected loss of precision occurred in trigonometric calculations.');
                    }
                }

                if (!angle.isZero() && nearZero) {
                    angle = new BigNumber([0, 0n, acc]);
                }
            } else {
                // 未归约时保留原角度的精度和噪声信息。
                angle = originalAngle;
            }

            return [angle, changeSign];
        }

        /**
         * 计算一个数的正弦。
         * - 该方法能够处理实数和复数输入，并返回主值。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 以弧度表示的实数或复数角；
         *   实数先按周期与象限归约，复数分别计算实部和虚部。
         * @returns {ComplexNumber} 代表 sin(x) 结果的 ComplexNumber 实例。
         */
        static sin(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            // 级数累加和参数还原保留 6 位保护位，返回时统一舍入到输入精度。
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);

            if (input.onlyReal) {
                // 将实数参数归约到 [0, π/4]，再用三倍角继续缩减。
                let [re, sign] = MathPlus._toLessThanHalfPi(workInput.re, 'sin', acc);

                if (re.isZero()) {
                    return new ComplexNumber([0, 0n, acc]);
                }

                const threshold = new BigNumber(1n, {pow: -1, acc: workAcc});
                const three = new BigNumber(3n, {pow: 0, acc: workAcc});
                const four = new BigNumber(4n, {pow: 0, acc: workAcc});
                let divideBy3 = 0;
                // 继续除以 3 可加快级数收敛，计算后用 sin(3x)=3sin(x)-4sin³(x) 逐层还原。
                for (; !MathPlus.realMinus(re, threshold).isNegative() && divideBy3 < 4; divideBy3++) {
                    re = MathPlus._divideApprox(re, three);
                }
                if (divideBy3 === 4) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: sin. Input: ${input.toString()}`);
                }

                const squareOfRe = MathPlus.realTimes(re, re);
                const max = Math.max(workAcc, CalcConfig.globalCalcAccuracy, 16) + 5;
                const minMag = BigNumber.getMag(re) - workAcc - 1;
                let mid = re;
                let result = new BigNumber(0n, {acc: workAcc});
                let i = 0;

                // sin(x)=x-x³/3!+x⁵/5!-...，相邻项递推可避免重复计算幂和阶乘。
                for (; BigNumber.getMag(mid) > minMag && !mid.isZero() && i < max; i++) {
                    result = MathPlus._addAlternatingTerm(result, mid, i);
                    mid = MathPlus._divideApprox(
                        MathPlus.realTimes(mid, squareOfRe),
                        new BigNumber(BigInt(2 * i + 2) * BigInt(2 * i + 3), {acc: workAcc})
                    );
                }

                if (i >= max) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: sin. Input: ${input.toString()}`);
                }

                result = MathPlus._withNoise(result, Math.max(BigNumber.getMag(mid), mid.noiseMag));
                // 反复应用三倍角公式 sin(3x) = 3sin(x) - 4sin³(x) 来还原结果
                for (; divideBy3 !== 0; divideBy3--) {
                    const squareOfResult = MathPlus.realTimes(result, result);
                    result = MathPlus.realTimes(
                        MathPlus.realMinus(
                            three,
                            MathPlus.realTimes(four, squareOfResult)
                        ),
                        result
                    );
                }

                return new ComplexNumber(new BigNumber(sign * result.mantissa, {
                    pow: result.power,
                    acc: acc,
                    noiseMag: result.noiseMag
                }));
            }

            // sin(a+bi) = sin(a)cosh(b) + i cos(a)sinh(b)。
            const [sinh, cosh] = MathPlus._realSinhCosh(workInput.im);
            return new ComplexNumber([
                MathPlus.realTimes(MathPlus.sin(workInput.re).re, cosh),
                MathPlus.realTimes(MathPlus.cos(workInput.re).re, sinh)
            ], {acc});
        }

        /**
         * 计算 x 的反正弦。
         * - 该函数能够处理实数和复数输入，并返回主值。
         * - 对于实数 `x` 且 `|x| <= 1`，使用 `arcsin(x) = arg(sqrt(1 - x²) + ix)` 计算，数值稳定性好。
         * - 对于实数 `x` 且 `|x| > 1`，结果为复数，使用基于对数的恒等式计算。
         * - 对于复数 `z`，使用 `arcsin(z) = i * arsh(-iz)`，纯虚输入归约为实数反双曲正弦。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；实数区间
         *   `[-1, 1]` 返回 `[-π/2, π/2]` 内主值，区间外以及复数输入按主对数分支返回复数。
         * @returns {ComplexNumber} 代表 arcsin(x) 结果的 ComplexNumber 实例。
         */
        static arcsin(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;

            if (input.onlyReal) {
                const re = input.re;
                const one = new ComplexNumber([0, 1n, acc]);
                const absInput = MathPlus.abs(input);

                // 使用恒等式 arcsin(x) = arg(sqrt(1 - x²) + ix)
                // 该恒等式在 x 接近 ±1 时比泰勒级数稳定。
                if (!MathPlus.minus(absInput, one).re.isPositive()) {
                    return MathPlus.arg([
                        MathPlus.sqrt(MathPlus.times(MathPlus.minus(one, re), MathPlus.plus(one, re))).re,
                        re
                    ]);
                }

                const piOver2 = MathPlus.divide(BigNumber.approximateConstant(CalcConfig.constants.pi), [0, 2n, acc]);
                // arch 的半角公式保留 |x| 接近 1 时的微小虚部。
                const imaginary = MathPlus.arch(absInput).re;
                return new ComplexNumber(re.isPositive()
                                         ? [piOver2.re, MathPlus.oppositeNumber(imaginary)]
                                         : [MathPlus.oppositeNumber(piOver2).re, imaginary]);
            }

            // 直接旋转分量，复用 arsh 的对称性和小参数级数，避免根式与 iz 相消。
            const rotated = MathPlus.arsh(new ComplexNumber([input.im, MathPlus.oppositeNumber(input.re)]));
            return new ComplexNumber([MathPlus.oppositeNumber(rotated.im), rotated.re], {acc});
        }

        /**
         * 计算 x 的余弦。
         * - 对于实数，使用范围缩减和泰勒级数进行高精度计算，并返回主值。
         * - 对于复数 a+bi，使用 cos(a)cosh(b) - i sin(a)sinh(b)。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 以弧度表示的实数或复数角；
         *   实数使用范围缩减，复数分别计算实部和虚部，输入精度决定级数停止阈值。
         * @returns {ComplexNumber} 代表 cos(x) 结果的 ComplexNumber 实例。
         * @throws {Error} 如果内部计算未能收敛。
         */
        static cos(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            // 级数累加和参数还原保留 6 位保护位，返回时统一舍入到输入精度。
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);

            if (input.onlyReal) {
                // 将实数参数归约到 [0, π/4]，再用四倍角继续缩减。
                let [re, sign] = MathPlus._toLessThanHalfPi(workInput.re, 'cos', acc);

                if (re.isZero()) {
                    return new ComplexNumber([0, sign, acc]);
                }

                const threshold = new BigNumber(1n, {pow: -1, acc: workAcc});
                const four = new BigNumber(4n, {pow: 0, acc: workAcc});
                const one = new BigNumber(1n, {pow: 0, acc: workAcc});
                const minusOne = new BigNumber(-1n, {pow: 0, acc: workAcc});
                const eight = new BigNumber(8n, {pow: 0, acc: workAcc});
                let divideBy4 = 0;
                // 继续除以 4 可加快级数收敛，计算后用 cos(4x)=8cos⁴(x)-8cos²(x)+1 还原。
                for (; !MathPlus.realMinus(re, threshold).isNegative() && divideBy4 < 3; divideBy4++) {
                    re = MathPlus._divideApprox(re, four);
                }
                if (divideBy4 === 3) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: cos. Input: ${input.toString()}`);
                }

                const squareOfRe = MathPlus.realTimes(re, re);
                const max = Math.max(workAcc, CalcConfig.globalCalcAccuracy, 16) + 5;
                const minMag = 0 - workAcc - 1;
                let mid = one;
                let result = new BigNumber(0n, {pow: 0, acc: workAcc});
                let i = 0;

                // cos(x)=1-x²/2!+x⁴/4!-...，使用相邻项递推累计。
                for (; BigNumber.getMag(mid) > minMag && !mid.isZero() && i < max; i++) {
                    result = MathPlus._addAlternatingTerm(result, mid, i);
                    mid = MathPlus._divideApprox(
                        MathPlus.realTimes(mid, squareOfRe),
                        new BigNumber(BigInt(2 * i + 1) * BigInt(2 * i + 2), {pow: 0, acc: workAcc})
                    );
                }

                if (i >= max) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: cos. Input: ${input.toString()}`);
                }

                result = MathPlus._withNoise(result, Math.max(BigNumber.getMag(mid), mid.noiseMag));
                // 反复应用四倍角公式还原原始结果
                for (; divideBy4 !== 0; divideBy4--) {
                    const squareOfResult = MathPlus.realTimes(result, result);
                    result = MathPlus.realPlus(
                        MathPlus.realTimes(
                            MathPlus.realPlus(squareOfResult, minusOne),
                            MathPlus.realTimes(eight, squareOfResult)
                        ),
                        one
                    );
                }

                const res = new ComplexNumber(new BigNumber(sign * result.mantissa, {
                    pow: result.power,
                    acc: acc,
                    noiseMag: result.noiseMag
                }));
                // 按结果自身的噪声判零，保留零点附近仍有有效数字的余弦值。
                return Public.zeroCorrect(res);
            }

            // cos(a+bi) = cos(a)cosh(b) - i sin(a)sinh(b)。
            const [sinh, cosh] = MathPlus._realSinhCosh(workInput.im);
            return new ComplexNumber([
                MathPlus.realTimes(MathPlus.cos(workInput.re).re, cosh),
                MathPlus.oppositeNumber(MathPlus.realTimes(MathPlus.sin(workInput.re).re, sinh))
            ], {acc});
        }

        /**
         * 计算 x 的反余弦。
         * - 利用 arccos(z) = ±i * arch(z) 返回主值，避免在 z 接近 1 时相减丢失精度。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；返回满足主值约定的
         *   `π/2 - arcsin(x)`，实数 `[-1, 1]` 的结果位于 `[0, π]`。
         * @returns {ComplexNumber} 代表 arccos(x) 结果的 ComplexNumber 实例。
         */
        static arccos(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;
            const workAcc = acc + 6;
            const inverseCosh = MathPlus.arch(MathPlus._complexInput(input, workAcc));
            // 用 ±i * arch(z) 避免 π/2 - arcsin(z) 在 z 接近 1 时相消。
            // 正实支割线沿用既有的正虚部，其余按输入虚部选择主值。
            const positiveImaginary = input.im.isNegative()
                || (input.onlyReal && MathPlus.realMinus(input.re, new BigNumber(1n, {acc})).isPositive());

            return new ComplexNumber(positiveImaginary
                                     ? [MathPlus.oppositeNumber(inverseCosh.im), inverseCosh.re]
                                     : [inverseCosh.im, MathPlus.oppositeNumber(inverseCosh.re)], {acc});
        }

        /**
         * 计算正切。实数使用正弦与余弦之商，复数通过旋转复用双曲正切。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 以弧度表示的实数或复数角。
         * @returns {ComplexNumber} tan(x)。
         * @throws {Error} 余弦为零时抛出除零错误。
         */
        static tan(x) {
            const input = MathPlus._complexInput(x);
            if (!input.onlyReal) {
                // tan(z) = -i·th(iz)，避免大虚部下复正弦与复余弦相除时实部分子相消。
                const rotated = MathPlus.th(new ComplexNumber([
                    MathPlus.oppositeNumber(input.im), input.re
                ]));
                return new ComplexNumber([rotated.im, MathPlus.oppositeNumber(rotated.re)]);
            }

            const sinAngle = MathPlus.sin(input);
            const cosAngle = Public.zeroCorrect(MathPlus.cos(input), sinAngle);

            return MathPlus.divide(sinAngle, cosAngle);
        }

        /**
         * 计算 x 的反正切；实数经范围缩减后使用泰勒级数，复数按分量计算并对极端量级归约。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；实数通过倒数和倍角
         *   归约到稳定区间，复数按分量公式返回主反正切值。
         * @returns {ComplexNumber} arctan(x)。
         * @throws {Error} 迭代未收敛时抛出。
         */
        static arctan(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            // 级数累加和参数还原保留 6 位保护位，返回时统一舍入到输入精度。
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);

            if (input.onlyReal) {
                let re = workInput.re;
                let isNegative = false;

                if (re.isNegative()) {
                    re = MathPlus.oppositeNumber(re);
                    isNegative = true;
                }

                // x > 1 时使用 arctan(x)=π/2-arctan(1/x)。
                let reciprocal = false;
                if (MathPlus.plus(re, [0, -1n, workAcc]).re.isPositive()) {
                    re = MathPlus.divide([0, 1n, workAcc], re).re;
                    reciprocal = true;
                }

                // 反复使用 tan(θ/2)=tanθ/(1+sqrt(1+tan²θ))，把参数缩减到 0.1 以内。
                let j = 0;
                for (; MathPlus.plus(re, [-1, -1n, workAcc]).re.isPositive() && j < 4; j++) {
                    re = MathPlus.divide(
                        re,
                        MathPlus.plus(
                            [0, 1n, workAcc],
                            MathPlus.sqrt(MathPlus.plus([0, 1n, workAcc], MathPlus.times(re, re)))
                        )
                    ).re;
                }
                if (j === 4) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: arctan. Input: ${input.toString()}`);
                }

                let [mid, mid_pow] = [re, re];
                const squareOfRe = MathPlus.realTimes(re, re);
                const max = Math.max(workAcc, CalcConfig.globalCalcAccuracy, 16) + 5;
                const minMag = BigNumber.getMag(re) - workAcc - 1;
                let result = new BigNumber(0n, {acc: workAcc});
                let i = 0;

                // arctan(x)=x-x³/3+x⁵/5-...；级数结果乘 2^j 后还原半角缩减。
                for (; BigNumber.getMag(mid) > minMag && !mid.isZero() && i < max; i++) {
                    result = MathPlus._addAlternatingTerm(result, mid, i);

                    mid_pow = MathPlus.realTimes(mid_pow, squareOfRe);
                    mid = MathPlus._divideApprox(
                        mid_pow,
                        new BigNumber(BigInt(2 * i + 3), {acc: workAcc})
                    );
                }
                if (i >= max) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: arctan. Input: ${input.toString()}`);
                }

                // 将级数结果乘以 2^j 来补偿半角公式的应用。
                result = MathPlus._withNoise(result, Math.max(BigNumber.getMag(mid), mid.noiseMag));
                result = MathPlus.realTimes(new BigNumber(2n ** BigInt(j), {acc: workAcc}), result);

                // 如果初始 x > 1，应用 arctan(x) = π/2 - arctan(1/x)。
                if (reciprocal) {
                    const halfPi = MathPlus.realDivide(
                        BigNumber.approximateConstant(CalcConfig.constants.pi),
                        new BigNumber(2n, {acc: workAcc})
                    );
                    result = MathPlus.realMinus(halfPi, result);
                }
                // 如果初始 x < 0，应用 arctan(-x) = -arctan(x)。
                return new ComplexNumber(isNegative ? MathPlus.oppositeNumber(result) : result, {acc});
            }

            // 复数小参数用 arctan(z) = -i * arth(iz)，避免对数的模舍入为 1。
            const mag = Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im));
            if (mag < -1) {
                const rotated = MathPlus._inverseHyperbolicSeries(new ComplexNumber([
                    MathPlus.oppositeNumber(input.im), input.re
                ]), 'arth');
                return new ComplexNumber([rotated.im, MathPlus.oppositeNumber(rotated.re)], {acc});
            }

            // 大参数先取倒数，保留对数商趋于 -1 时会丢失的小分量和实部符号。
            if (mag > 0) {
                const reciprocal = MathPlus.arctan(MathPlus.divide([0, 1n, workAcc], workInput));
                const negative = input.re.isNegative() || (input.re.isZero() && input.im.isNegative());
                const halfPi = MathPlus.divide(BigNumber.approximateConstant(CalcConfig.constants.pi, workAcc), [0, negative ? -2n : 2n, workAcc]);
                return new ComplexNumber(MathPlus.minus(halfPi, reciprocal), {acc});
            }

            // 分别计算两分量，避免单位模附近的复对数把较小分量吞掉。
            const one = [0, 1n, workAcc];
            const imMinusOne = MathPlus.minus(workInput.im, one).re;
            const imPlusOne = MathPlus.plus(workInput.im, one).re;
            const lowerNorm = MathPlus.abs(new ComplexNumber([workInput.re, imMinusOne]));
            const upperNorm = MathPlus.abs(new ComplexNumber([workInput.re, imPlusOne]));
            if (lowerNorm.isZero() || upperNorm.isZero()) {
                throw new Error(`[MathPlus] mathematical error: Unable to calculate arctan, input cannot be ${input.toString()}.`);
            }

            // Re(arctan z) = arg(1-x²-y² + 2xi)/2，因式形式保留 y 接近 ±1 时的差值。
            const realBase = MathPlus.minus(
                MathPlus.times(MathPlus.oppositeNumber(imMinusOne), imPlusOne),
                MathPlus.times(workInput.re, workInput.re)
            ).re;
            const angle = MathPlus.arg(new ComplexNumber([
                realBase, MathPlus.times([0, 2n, workAcc], workInput.re).re
            ])).re;
            // Im(arctan z) = arsh(2y / (|z-i| |z+i|))/2，避免对数商舍入为 1。
            const imaginary = MathPlus.arsh(MathPlus.divide(
                MathPlus.divide(MathPlus.times([0, 2n, workAcc], workInput.im), lowerNorm), upperNorm
            )).re;
            return new ComplexNumber(MathPlus.divide(new ComplexNumber([
                input.re.isZero() && input.im.isNegative() ? MathPlus.oppositeNumber(angle) : angle,
                imaginary
            ]), [0, 2n, workAcc]), {acc});
        }

        /**
         * 计算 x 的双曲正弦。
         * - 对于复数 a+bi，使用 sinh(a)cos(b) + i cosh(a)sin(b)。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数自变量；
         *   较大实部可能触发指数结果规模保护。
         * @returns {ComplexNumber} 代表 sinh(x) 结果的 ComplexNumber 实例。
         */
        static sh(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            const workInput = MathPlus._complexInput(input, acc + 6);
            const [sinh, cosh] = MathPlus._realSinhCosh(workInput.re);

            if (input.onlyReal) {
                return new ComplexNumber(sinh, {acc});
            }
            return new ComplexNumber([
                MathPlus.realTimes(sinh, MathPlus.cos(workInput.im).re),
                MathPlus.realTimes(cosh, MathPlus.sin(workInput.im).re)
            ], {acc});
        }

        /**
         * 计算 x 的反双曲正弦。
         * - 小参数使用奇次幂级数，复数用半角恒等式归约，实数使用稳定的对数定义。
         * - 能够自动处理实数和复数输入。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；按
         *   `ln(x + sqrt(x² + 1))` 的主分支计算，实数输入始终得到实数结果。
         * @returns {ComplexNumber} 代表 arsinh(x) 结果的 ComplexNumber 实例。
         */
        static arsh(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;

            if (Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im)) < -1) {
                return MathPlus._inverseHyperbolicSeries(input, 'arsh');
            }

            // 利用奇函数性质归约到右半平面及正虚轴，避免相消并保持主平方根的分支。
            if (input.re.isNegative() || (input.re.isZero() && input.im.isNegative())) {
                return MathPlus.oppositeNumber(MathPlus.arsh(MathPlus.oppositeNumber(input)));
            }

            if (!input.onlyReal) {
                // sinh(w/2) = z / sqrt(2(1 + sqrt(1 + z²)))；右半平面的主平方根无需相减。
                // 保护位随量级增加，补偿还原时的 2^j 放大。
                const mag = Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im));
                const workAcc = acc + Math.max(6, Math.ceil(Math.log10(Math.max(1, mag))) + 8);
                const one = [0, 1n, workAcc];
                let reduced = MathPlus._complexInput(input, workAcc);
                let j = 0;

                for (; Math.max(BigNumber.getMag(reduced.re), BigNumber.getMag(reduced.im)) >= -1 && j < 64; j++) {
                    // 1-y² 写成 (1-y)(1+y)，保留靠近 ±i 时的微小差值。
                    const squarePlusOne = new ComplexNumber([
                        MathPlus.plus(
                            MathPlus.times(reduced.re, reduced.re),
                            MathPlus.times(MathPlus.minus(one, reduced.im), MathPlus.plus(one, reduced.im))
                        ).re,
                        MathPlus.times(MathPlus.times([0, 2n, workAcc], reduced.re), reduced.im).re
                    ]);
                    reduced = MathPlus.divide(reduced, MathPlus.sqrt(MathPlus.times(
                        [0, 2n, workAcc],
                        MathPlus.plus(one, MathPlus.sqrt(squarePlusOne))
                    )));
                }

                if (j >= 64) {
                    throw new Error(`[MathPlus] mathematical error: Unreliable result, error source: arsh. Input: ${input.toString()}`);
                }

                return new ComplexNumber(MathPlus.times(
                    MathPlus._inverseHyperbolicSeries(reduced, 'arsh'),
                    [0, 2n ** BigInt(j), workAcc]
                ), {acc});
            }

            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);
            return new ComplexNumber(MathPlus.ln(
                MathPlus.plus(
                    workInput,
                    MathPlus.sqrt(
                        MathPlus.plus(MathPlus.times(workInput, workInput), [0, 1n, workAcc])
                    )
                )
            ), {acc});
        }

        /**
         * 计算 x 的双曲余弦。
         * - 对于复数 a+bi，使用 cosh(a)cos(b) + i sinh(a)sin(b)。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数自变量；
         *   较大实部可能触发指数结果规模保护。
         * @returns {ComplexNumber} 代表 cosh(x) 结果的 ComplexNumber 实例。
         */
        static ch(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            const workInput = MathPlus._complexInput(input, acc + 6);
            const [sinh, cosh] = MathPlus._realSinhCosh(workInput.re);

            if (input.onlyReal) {
                return new ComplexNumber(cosh, {acc});
            }
            return new ComplexNumber([
                MathPlus.realTimes(cosh, MathPlus.cos(workInput.im).re),
                MathPlus.realTimes(sinh, MathPlus.sin(workInput.im).re)
            ], {acc});
        }

        /**
         * 计算 x 的反双曲余弦。
         * - 大参数使用主对数公式，其余使用半角恒等式 arch(z) = 2 arsh(sqrt((z - 1)/2))。
         * - 能够自动处理实数和复数输入。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；返回
         *   `ln(x + sqrt(x - 1)sqrt(x + 1))` 的主值。实数 `x >= 1` 时结果为非负实数，其他实数可得到复数。
         * @returns {ComplexNumber} 代表 arcosh(x) 结果的 ComplexNumber 实例。
         */
        static arch(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);
            const one = [0, 1n, workAcc];

            // 远离单位圆时直接取对数，避免 arsh 反复半角归约放大噪声估计。
            // 分别取两个主平方根，保留左半平面及负实轴上的分支符号。
            if (Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im)) >= 1) {
                const product = MathPlus.times(
                    MathPlus.sqrt(MathPlus.minus(workInput, one)),
                    MathPlus.sqrt(MathPlus.plus(workInput, one))
                );
                return new ComplexNumber(MathPlus.ln(MathPlus.plus(workInput, product)), {acc});
            }

            // arch(z) = 2 arsh(sqrt((z - 1)/2))，在 z 接近 1 以及零附近均无需取单位模的对数。
            return new ComplexNumber(MathPlus.times(
                [0, 2n, workAcc],
                MathPlus.arsh(MathPlus.sqrt(MathPlus.divide(
                    MathPlus.minus(workInput, one),
                    [0, 2n, workAcc]
                )))
            ), {acc});
        }

        /**
         * 分别计算双曲正切的实部与虚部，使用平方和作分母。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数自变量；
         *   分母为零的复数点会被拒绝。
         * @returns {ComplexNumber} tanh(x)。
         */
        static th(x) {
            const input = MathPlus._complexInput(x);
            const acc = input.acc;
            const workAcc = acc + 6;
            const {re, im} = MathPlus._complexInput(input, workAcc);
            const one = new BigNumber(1n, {acc: workAcc});
            let sinh, cosh, scaleSquared;

            if (BigNumber.getMag(re) < -1) {
                // 极小实部会使指数舍入为 1，用双曲正弦级数保留到虚轴的距离。
                [sinh, cosh] = MathPlus._realSinhCosh(re);
                scaleSquared = one;
            } else {
                // 令 q = exp(-2|x|)，将 sinh(x)、cosh(x) 同乘 2exp(-|x|)，避免正指数溢出。
                const negative = re.isNegative();
                const factor = new BigNumber(negative ? 2n : -2n, {acc: workAcc});
                const q = MathPlus.exp(MathPlus.realTimes(re, factor)).re;
                sinh = negative ? MathPlus.realMinus(q, one) : MathPlus.realMinus(one, q);
                cosh = MathPlus.realPlus(one, q);
                scaleSquared = MathPlus.realTimes(new BigNumber(4n, {acc: workAcc}), q);
            }

            if (input.onlyReal) {
                return new ComplexNumber(MathPlus.realDivide(sinh, cosh), {acc});
            }

            // th(x+iy) = (sinh(x)cosh(x) + i sin(y)cos(y)) / (sinh²(x) + cos²(y))。
            const cos = MathPlus.cos(im).re;
            if (cos.isZero()) {
                // 此时为 coth(x)，直接相除可保留任意小的非零偏移，x = 0 仍报除零。
                return new ComplexNumber(MathPlus.realDivide(cosh, sinh), {acc});
            }

            // 分子、分母同乘缩放因子的平方。若 sinh² 低于分母的工作精度，避免将极小实部平方至下溢。
            const scaledCos = MathPlus.realTimes(scaleSquared, cos);
            const cosTerm = MathPlus.realTimes(scaledCos, cos);
            const squareBound = 2 * (Math.max(BigNumber.getMag(sinh), sinh.noiseMag) + 1);
            const denominator = squareBound <= BigNumber.getMag(cosTerm) - workAcc
                                ? MathPlus._withNoise(cosTerm, squareBound)
                                : MathPlus.realPlus(MathPlus.realTimes(sinh, sinh), cosTerm);
            return new ComplexNumber([
                MathPlus.realDivide(MathPlus.realTimes(sinh, cosh), denominator),
                MathPlus.realDivide(MathPlus.realTimes(scaledCos, MathPlus.sin(im).re), denominator)
            ], {acc});
        }

        /**
         * 计算反双曲正切。
         * 小参数使用奇次幂级数，大参数先取倒数，其余通过 arctan 的分量公式求值。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；按
         *   `ln((1+x)/(1-x))/2` 返回主值，实数 `x = ±1` 为奇点，`|x| > 1` 返回复数。
         * @returns {ComplexNumber} artanh(x)。
         */
        static arth(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;

            if (Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im)) < -1) {
                return MathPlus._inverseHyperbolicSeries(input, 'arth');
            }

            const workAcc = acc + 6;
            const workInput = MathPlus._complexInput(input, workAcc);
            const one = new ComplexNumber([0, 1n, workAcc]);

            // 大参数的对数商接近 -1，先取倒数再补回主值虚部，保留微小实部。
            if (Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im)) > 0) {
                const reciprocal = MathPlus.arth(MathPlus.divide(one, workInput));
                const halfPi = MathPlus.divide(
                    BigNumber.approximateConstant(CalcConfig.constants.pi, workAcc),
                    [0, input.im.isNegative() ? -2n : 2n, workAcc]
                );
                return new ComplexNumber([
                    reciprocal.re,
                    MathPlus.realPlus(reciprocal.im, halfPi.re)
                ], {acc});
            }

            // 保留实轴奇点的既有报错，其余复用反正切的分量公式。
            const denominator = Public.zeroCorrect(MathPlus.minus(one, workInput));

            if (denominator.isZero()) {
                throw new Error('[MathPlus] mathematical error: Division by zero.');
            }
            if (MathPlus.plus(one, workInput).isZero()) {
                throw new Error('[MathPlus] mathematical error: ln(0) is undefined.');
            }

            const rotated = MathPlus.arctan(new ComplexNumber([
                MathPlus.oppositeNumber(workInput.im), workInput.re
            ]));
            // 实轴 x > 1 时取 +π/2 虚部，与 Log(负实数) 的 +π 约定一致。
            const imaginary = input.onlyReal && input.re.isPositive() ? MathPlus.abs(rotated.re).re : MathPlus.oppositeNumber(rotated.re);
            return new ComplexNumber([rotated.im, imaginary], {acc});
        }

        /**
         * 计算一个数的阶乘 (x!)。
         * - 对于非负整数 n，n! = 1 * 2 * ... * n，0! = 1。
         * - 对于非整数、负数和复数，此函数计算伽玛函数 Γ(x + 1)。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 阶乘参数；不超过 100000 的非负整数
         *   走精确的 BigInt 分治乘积，更大的正整数和其他非极点值通过 `Γ(x + 1)` 近似计算。
         * @returns {ComplexNumber} 代表 x! 结果的 ComplexNumber 实例。
         * @throws {Error} 如果输入为负整数，或计算结果超出数值范围。
         */
        static fact(x) {
            /**
             * 使用 BigInt 分治求积计算非负整数阶乘，结果由外层按目标精度舍入。
             *
             * @param {bigint} num - 已通过非负性和计算范围校验的整数。
             * @returns {bigint} n 的阶乘。
             */
            function factorialOptimized(num) {
                if (num === 0n || num === 1n) {
                    return 1n;
                }

                /**
                 * 将整数闭区间二分求积；短区间直接累乘，减少递归开销。
                 * @param {bigint} start - 闭区间起点；递归入口保证非负且不大于 `end`。
                 * @param {bigint} end - 闭区间终点；区间按中点二分，单元素区间直接返回该整数。
                 * @returns {bigint} 从 start 到 end 的所有整数的乘积。
                 */
                function rangeProduct(start, end) {
                    if (start > end) {
                        return 1n;
                    }
                    if (start === end) {
                        return start;
                    }

                    // 当范围很小时，直接计算，避免过多递归开销
                    if (end - start < 13n) {
                        let res = 1n;
                        for (let i = start; i <= end; i++) {
                            res *= i;
                        }
                        return res;
                    }

                    // 分治
                    const mid = start + (end - start) / 2n;
                    const leftProduct = rangeProduct(start, mid);
                    const rightProduct = rangeProduct(mid + 1n, end);

                    return leftProduct * rightProduct;
                }

                return rangeProduct(1n, num);
            }

            // 只在负实轴上检查整数极点，精确的非整数仍走反射公式。
            const cleaned = Public.cleanNoise(MathPlus._complexInput(x));
            const input = cleaned.onlyReal && cleaned.re.isNegative()
                          ? MathPlus._correctRoundingInput(cleaned) : cleaned;
            const acc = input.acc;

            if (input.onlyReal && input.re.isInteger()) {
                const re = input.re;

                if (re.isNegative()) {
                    throw new Error('[MathPlus] mathematical error: Negative integer factorial undefined.');
                }

                // 限制完整阶乘的计算量；更大的正整数使用下方的 Lanczos 近似。
                const maxFactorialInput = 100_000n;
                const maxFactorialMag = 5; // 与 maxFactorialInput 的十进制数量级保持一致
                // 先检查数量级，确保展开整数时只需很小的十次幂。
                if (BigNumber.getMag(re) <= maxFactorialMag) {
                    const realNumber = re.mantissa * BigNumber.pow10(re.power);
                    if (realNumber <= maxFactorialInput) {
                        const result = new BigNumber(factorialOptimized(realNumber), {acc});
                        if (re.noiseMag === -Infinity) {
                            return new ComplexNumber(result);
                        }
                        // Γ'(n+1) = n!·(H_n - γ)，用 1 + ln(n) 给谐和数定界。
                        const derivativeMag = BigNumber.getMag(result) +
                            Math.ceil(Math.log10(1 + Math.log(Number(realNumber))));
                        return new ComplexNumber(MathPlus._withNoise(result, re.noiseMag + derivativeMag));
                    }
                }
            }

            // 大正整数、非整数和复数阶乘使用兰佐斯近似计算 Γ(x+1)。
            let option;
            // 按目标精度选择最小够用的 Lanczos 系数集，避免无谓的大精度运算。
            if (acc <= 40) {
                option = 'lanczos_n20';
            } else if (acc <= 75) {
                option = 'lanczos_n40';
            } else if (acc <= 155) {
                option = 'lanczos_n82';
            } else {
                option = 'lanczos_n164';
            }
            if (acc > CalcConfig.MAX_GLOBAL_CALC_ACCURACY) {
                console.warn(`[MathPlus] The required accuracy(${acc}) is too high. Input: ${x.toString()}`);
            }

            const calcAcc = CalcConfig.constants[option].acc;
            const g = CalcConfig.constants[option].g;
            const p = CalcConfig.constants[option].p;

            let calcNum = MathPlus._complexInput(input, calcAcc);

            // 先在正半平面计算，再由 Γ(z)Γ(1-z)=π/sin(πz) 反射回原参数。
            // Re(z) ∈ [-0.5, 0) 时用 z! = (z + 1)! / (z + 1) 平移到 [0.5, 1)，
            // 既避开近零处的反射与复数 sin 小参相消，也省去一次三角函数计算；
            // Re(z) < -0.5 时再由 Γ(z)Γ(1-z) = π/sin(πz) 反射回原参数。
            let reflection = false;
            let shiftedUp = false;
            if (calcNum.re.isNegative()) {
                const half = new BigNumber([-1, 5n, calcAcc]);
                if (!MathPlus.realPlus(calcNum.re, half).isNegative()) {
                    calcNum = MathPlus.plus(calcNum, [0, 1n, calcAcc]);
                    shiftedUp = true;
                } else {
                    calcNum = MathPlus.oppositeNumber(calcNum);
                    reflection = true;
                }
            }

            // 仅 Lanczos 级数求和保留 calcAcc，抵抗各项正负相消。
            let sum = BigNumber.approximateConstant(p[0]);
            for (let i = 1; i < p.length; i++) {
                sum = MathPlus.plus(
                    sum,
                    MathPlus.divide(BigNumber.approximateConstant(p[i]), MathPlus.plus(calcNum, new BigNumber(i, {
                        acc: calcAcc
                    })))
                );
            }

            // 后续乘方与反射改用动态 workAcc：基础保护位 10 + 指数放大补偿 (inputMag + 2)，且不超过 calcAcc。
            const inputMag = Math.max(
                0,
                BigNumber.getMag(calcNum.re),
                BigNumber.getMag(calcNum.im)
            );
            const workAcc = Math.min(calcAcc, acc + inputMag + 12);

            const workNum = MathPlus._complexInput(calcNum, workAcc);
            const workG = new BigNumber(g, {acc: workAcc});
            const workE = BigNumber.approximateConstant(CalcConfig.constants.e, workAcc);

            // 应用完整的兰佐斯公式：Γ(z+1) = ((z + g + 1/2) / e)^(z + 1/2) * A(z)
            let result = MathPlus._complexInput(sum, workAcc);
            const mid = MathPlus.plus(workNum, [-1, 5n, workAcc]);
            result = MathPlus.times(
                result,
                MathPlus.pow(
                    MathPlus.divide(MathPlus.plus(mid, workG), workE),
                    mid
                )
            );

            // 反射公式：对实部先按最近整数 k 归约，再用 workAcc 计算 sin(π(r + bi))，避免 440 位归约和极点相消。
            if (shiftedUp) {
                // workNum 已是 (input + 1) 在 workAcc 下的值，且 Re(workNum) ∈ [0.5, 1)，除法数值稳定。
                result = MathPlus.divide(result, workNum);
            } else if (reflection) {
                const workPi = BigNumber.approximateConstant(CalcConfig.constants.pi, workAcc);
                const workInput = MathPlus._complexInput(input, workAcc);
                const numerator = MathPlus.times(workInput, workPi);

                let reducedRe;
                let isOddK;
                /** @type {ExactRatio|undefined} */
                const ratio = input.re[BigNumber._ratio];
                if (ratio) {
                    // 反射分支的实部为 -p/q。先用整数求到最近极点 -k 的带符号距离，再转为工作精度。
                    const k = (ratio.p + ratio.q / 2n) / ratio.q;
                    const offset = k * ratio.q - ratio.p;
                    reducedRe = offset === 0n ? new BigNumber(0n, {acc: workAcc}) :
                                MathPlus._divideDecimal(offset, ratio.q, 0, workAcc, -Infinity);
                    isOddK = (k & 1n) !== 0n;
                } else if (workInput.re.power >= 0) {
                    // 实部已是整数（负实整数已在函数入口拦截，此处虚部必然非零）。
                    reducedRe = new BigNumber([0, 0n, workAcc]);
                    isOddK = workInput.re.power === 0 && (workInput.re.mantissa & 1n) !== 0n;
                } else {
                    const half = new BigNumber([-1, 5n, workAcc]);
                    const nearestK = MathPlus.floor(MathPlus.realPlus(workInput.re, half)).re;
                    reducedRe = MathPlus.realMinus(workInput.re, nearestK);
                    isOddK = !nearestK.isZero() && nearestK.power === 0 && (nearestK.mantissa & 1n) !== 0n;
                }

                const sinArg = MathPlus.times(
                    new ComplexNumber([reducedRe, workInput.im], {acc: workAcc}),
                    workPi
                );
                let sinVal = MathPlus.sin(sinArg);
                if (isOddK) {
                    sinVal = MathPlus.oppositeNumber(sinVal);
                }

                result = MathPlus.divide(
                    numerator,
                    MathPlus.times(sinVal, result)
                );
            }

            return MathPlus._complexInput(result, acc);
        }

        /**
         * 计算 x 的伽玛函数 (Γ(x))。
         * - 对零和负整数以外的实数或复数，返回 Γ(x)。
         * - 一般使用 Γ(x) = (x-1)!，接近零的非零参数使用 Γ(x) = (x+1)! / (x+1) / x。
         * - 计算委托给 `fact`，不在此处另行展开 Lanczos 近似。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 伽玛函数参数；允许一般复数，
         *   但零和负整数是极点。实部较小时通过反射/递推移入 Lanczos 近似的稳定区域。
         * @returns {ComplexNumber} 代表 Γ(x) 结果的 ComplexNumber 实例。
         * @throws {Error} 如果输入为 0 或负整数，此时伽玛函数未定义。
         */
        static gamma(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;

            // 接近零时改用 Γ(x) = (x+1)! / (x+1) / x，既避免 x - 1 舍入到极点 -1，
            // 又保证 Re(x + 1) > 0.9，绕过 fact 的反射分支及复数 sin 的小参相消。
            if (!input.isZero() && Math.max(BigNumber.getMag(input.re), BigNumber.getMag(input.im)) <= -2) {
                const xPlus1 = MathPlus.plus(input, [0, 1n, acc]);
                return MathPlus.divide(
                    MathPlus.divide(MathPlus.fact(xPlus1), xPlus1),
                    input
                );
            }

            // 负小数减一可能丢失末位并落到整数极点，改用原参数检查极点。
            if (input.re.isNegative() && !input.re.isInteger()) {
                return MathPlus.divide(MathPlus.fact(input), input);
            }
            return MathPlus.fact(MathPlus.plus(input, [0, -1n, acc]));
        }

        /**
         * 取整前修正实数边界。噪声容差若已接近个位，就保留原小数，避免整段小数被吸附到整数。
         * @private
         * @param {ComplexNumber} input - 待取整的纯实数。
         * @returns {ComplexNumber} 修正后的实数。
         */
        static _correctRoundingInput(input) {
            const {power, noiseMag, acc} = input.re;
            if (power >= 0 || noiseMag === -Infinity) {
                return input;
            }
            const margin = Public.noiseMargin(acc);
            return noiseMag + margin < -1 ? Public.integerCorrect(Public.cleanNoise(input)) : input;
        }

        /**
         * 各分量独立取整。整数除法向零截断，仅在有余数且符号与取整方向一致时调整一单位。
         * @private
         * @param {ComplexNumber} input - 待取整的数值。
         * @param {bigint} direction - 向下取整为 -1n，向上取整为 1n。
         */
        static _roundInteger(input, direction) {
            if (!input.onlyReal) {
                return new ComplexNumber([
                    MathPlus._roundInteger(new ComplexNumber(input.re), direction).re,
                    MathPlus._roundInteger(new ComplexNumber(input.im), direction).re
                ]);
            }

            const corrected = MathPlus._correctRoundingInput(input);
            const re = corrected.re;
            if (re.isInteger()) {
                return corrected;
            }

            /** @type {ExactRatio|undefined} */
            const ratio = re[BigNumber._ratio];
            let integer;
            if (ratio) {
                integer = (re.isNegative() ? -ratio.p : ratio.p) / ratio.q;
            } else {
                const pow = -re.power;
                integer = pow > re.acc ? 0n : re.mantissa / BigNumber.pow10(pow);
            }
            if (re.isNegative() === (direction < 0n)) {
                integer += direction;
            }

            const result = MathPlus._complexInput(integer, re.acc);
            // 大整数本身也可能超出有效位数，后续四则运算应使用取整后的精确值。
            if (result.re.noiseMag !== -Infinity) {
                result.re[BigNumber._ratio] = {p: integer < 0n ? -integer : integer, q: 1n};
            }
            return result;
        }

        /**
         * 计算一个数的向下取整 (floor)。
         * - 对于实数 x，返回不大于 x 的最大整数。
         * - 对于复数 a + bi，返回 floor(a) + floor(b)i。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 要向负无穷方向取整的值；
         *   可为实数或复数，复数按实部和虚部分别向下取整，整数输入保持不变。
         * @returns {ComplexNumber} 代表向下取整结果的 ComplexNumber 实例。
         */
        static floor(x) {
            return MathPlus._roundInteger(MathPlus._complexInput(x), -1n);
        }

        /**
         * 计算一个数的向上取整 (ceiling)。
         * - 对于实数 x，返回不小于 x 的最小整数。
         * - 对于复数 a + bi，遵循分部计算的原则，返回 ceil(a) + ceil(b)i。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 要向正无穷方向取整的值；
         *   可为实数或复数，复数按实部和虚部分别向上取整，整数输入保持不变。
         * @returns {ComplexNumber} 代表向上取整结果的 ComplexNumber 实例。
         */
        static ceil(x) {
            return MathPlus._roundInteger(MathPlus._complexInput(x), 1n);
        }

        /**
         * 计算一个数的绝对值（或模）。
         * - 对于实数 x, |x| 是其到 0 的距离。
         * - 对于复数 z = a + bi，先缩放分量，再以 M * sqrt(1 + (m/M)²) 计算模，M、m 分别为较大和较小分量的绝对值。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；实数返回通常的
         *   非负绝对值，复数返回 `sqrt(re² + im²)` 的非负实数模。
         * @returns {ComplexNumber} 一个纯实数的 ComplexNumber 实例，代表输入值的绝对值。
         */
        static abs(x) {
            const input = MathPlus._complexInput(x);
            const re = input.re, im = input.im;

            if (input.onlyReal) {
                return re.isNegative() ? new ComplexNumber(MathPlus.oppositeNumber(re)) : input;
            }

            if (input.re.isZero()) {
                return im.isNegative() ? new ComplexNumber(MathPlus.oppositeNumber(im)) : new ComplexNumber(im);
            }

            const acc = input.acc;
            const workAcc = acc + 6;
            const scale = Math.max(re.power, im.power);
            const absRe = re.isNegative() ? MathPlus.oppositeNumber(re) : re;
            const absIm = im.isNegative() ? MathPlus.oppositeNumber(im) : im;

            // 指数差远超计算精度时，小分量的平方低于保护位，也无需构造比值。
            if (Math.abs(re.power - im.power) > workAcc + acc) {
                const major = re.power === scale ? absRe : absIm;
                return new ComplexNumber(MathPlus._withNoise(major, Math.max(re.noiseMag, im.noiseMag)));
            }

            // 先移除共同指数，在有界范围内计算 M * sqrt(1 + (m / M)^2)。
            const scaledRe = new BigNumber(absRe, {pow: -scale, acc: workAcc});
            const scaledIm = new BigNumber(absIm, {pow: -scale, acc: workAcc});
            const [major, minor] = MathPlus.realMinus(scaledRe, scaledIm).isNegative()
                                   ? [scaledIm, scaledRe] : [scaledRe, scaledIm];
            const ratio = MathPlus.realDivide(minor, major);
            const sum = MathPlus.realPlus(new BigNumber(1n, {acc: workAcc}), MathPlus.realTimes(ratio, ratio));
            const norm = MathPlus.realTimes(major, MathPlus.sqrt(sum).re);

            // 极小的模长在恢复指数前，先按内部可表示的最低位舍入。
            const availableDigits = (scale - Number.MIN_SAFE_INTEGER) + BigNumber.getMag(norm) + 1;
            const rounded = new BigNumber(norm, {acc: Math.min(acc, availableDigits)});
            return new ComplexNumber(new BigNumber(rounded, {pow: scale}), {acc});
        }

        /**
         * 计算一个数的符号函数 (signum function)。
         * - 对于实数 x：如果 x>0, 返回 1; 如果 x<0, 返回 -1; 如果 x=0, 返回 0。
         * - 对于复数 z (z≠0): 返回 z / |z|，这是一个模为 1 的复数，指向 z 的方向。
         * - 对于复数 z=0: 返回 0。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 实数或复数；零返回零，非零值
         *   返回单位方向 `x / abs(x)`，因此复数结果位于单位圆而不只是 `±1`。
         * @returns {ComplexNumber} 代表 sgn(x) 结果的 ComplexNumber 实例。
         */
        static sgn(x) {
            const input = Public.cleanNoise(MathPlus._complexInput(x));
            const acc = input.acc;

            if (input.isZero()) {
                return new ComplexNumber([0, 0n, acc]);
            }

            if (input.onlyReal) {
                const result = input.re.isPositive() ? [0, 1n, acc] : [0, -1n, acc];
                return new ComplexNumber(result);
            }
            if (input.re.isZero()) {
                const result = input.im.isPositive() ? [0, 1n, acc] : [0, -1n, acc];
                return new ComplexNumber([[0, 0n, acc], result]);
            }
            return MathPlus.divide(input, MathPlus.abs(input));
        }

        /**
         * 将角度从度 (degree) 转换为弧度 (radian)。
         * - 计算公式为：radians = degrees * π / 180。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} x - 以角度制表示的实数或复数值；
         *   通过乘以 `π / 180` 转为弧度，返回值精度受输入与圆周率常量共同限制。
         * @returns {ComplexNumber} 代表转换后弧度值的 ComplexNumber 实例。
         */
        static degree(x) {
            const input = MathPlus._arithmeticInput(x);
            const acc = input.acc;

            return MathPlus.times(
                MathPlus.divide(input, [1, 18n, acc]),
                BigNumber.approximateConstant(CalcConfig.constants.pi)
            );
        }

        /**
         * 计算用户定义的 f(x) 或 g(x)，并保留相互引用的上下文。
         *
         * @private
         * @param {'f'|'g'} token - 本次要进入的自定义函数名；用于选择表达式并保留另一函数的引用。
         * @param {object} funcs - `f`、`g` 的原始表达式或编译结果；被调用函数可引用另一项。
         *   缺失当前 `token` 对应表达式时视为未定义函数。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} unknown - 代入表达式中 `[x]` 的值；
         *   按 `acc` 转换后进入函数求值上下文。
         * @param {number} acc - 递归求值使用的正整数有效位数；沿用外层计算精度，避免嵌套调用降精度。
         * @param {boolean} [verify=true] - 沿用外层求值的复核状态。
         * @returns {ComplexNumber} 函数值。
         */
        static _customFunc(token, funcs, unknown, acc, verify = true) {
            const body = funcs[token];
            if (body === undefined) {
                throw new Error(`[MathPlus] input error: Function ${token} is undefined or cyclically called.`);
            }
            const another = token === 'f' ? 'g' : 'f';
            let compiled = body;
            if (!Array.isArray(body?.rpn)) {
                if (typeof body === 'string') {
                    compiled = MathPlus._customFuncCache.get(body);
                    if (compiled === undefined) {
                        compiled = MathPlus.compile(body, {acc});
                        if (MathPlus._customFuncCache.size === 2) {
                            MathPlus._customFuncCache.delete(MathPlus._customFuncCache.keys().next().value);
                        }
                    } else {
                        MathPlus._customFuncCache.delete(body);
                    }
                    // 字符串编译不绑定变量或精度，每次仍使用当前上下文执行指令。
                    MathPlus._customFuncCache.set(body, compiled);
                } else {
                    compiled = MathPlus.compile(body, {acc});
                }
            }
            return MathPlus.evalRPN(compiled.rpn, {[another]: funcs[another], unknown, acc}, verify);
        }

        /**
         * 将宽松输入转换为显式结构的词元，供 Pratt 解析器消费。
         * @param {string} expr - 内部表达式。
         * @returns {{tokens:string[],lastTokenInfo:object}} 已补全结构的词元及省略括号规则使用的末态。
         * @private
         */
        static _normalizeExpressionTokens(expr) {
            expr = expr.replaceAll('[cdot]', '').replaceAll('**', '^').replace(/\s/g, '');

            // 补齐隐式乘法、一元符号、绝对值和缺失括号，保留既有输入规则。
            let [output, input] = [[], Public.tokenizer(expr, {baseNumberMode: 'together'})];
            if (input[0] === 'error') {
                throw new MathPlus._ExpressionSyntaxError(`[MathPlus] syntax error: Illegal input (${input[1]}).`);
            }

            // 只允许在竖线前补齐原本缺失的右括号，保留完整括号内的嵌套绝对值语义。
            const unmatchedParens = [];
            const inputOffsets = [0];
            for (let i = 0; i < input.length; i++) {
                inputOffsets.push(inputOffsets[i] + input[i].length);
                if (input[i] === '(') {
                    unmatchedParens.push(i);
                } else if (input[i] === ')') {
                    unmatchedParens.pop();
                }
            }
            const missingRightParens = new Set(unmatchedParens);
            const openParens = [];

            let lastTokenInfo = {};
            // kh 记录输入括号层级，minKh 记录需要补齐的左括号个数。
            let kh = 0, minKh = 0, scopeLevel = 0;
            const implicitGroups = []; // 按嵌套顺序记录各作用域中待闭合的隐式乘法分组。
            const openAfter = [];   // 延迟插入 '(' 的计数表

            const orderOfTimes = Public.getTokenInfo('*').priority;
            const orderOfInvisibleTimes = Public.getTokenInfo('&').priority;
            const absKhStack = []; // 栈用于跟踪绝对值符号的嵌套层级。
            // 只按实际输入作用域记录边界；延迟补入的分组括号不影响作用域生命周期。
            const boundaryIndices = new Map();

            const pushToken = (token) => {
                const info = Public.getTokenInfo(token);
                if (info.class === 'func' && info.priority > orderOfInvisibleTimes) {
                    boundaryIndices.set(scopeLevel, output.length);
                }
                output.push(token);
            };

            for (let i = 0; i < input.length; i++) {
                scopeLevel = kh;
                let currentToken = input[i];
                const absoluteParens = absKhStack[absKhStack.length - 1];
                if (
                    currentToken === '|' && absoluteParens > 0 &&
                    !['front', 'middle'].includes(lastTokenInfo.funcPlace) &&
                    !['(', ','].includes(lastTokenInfo.token) &&
                    missingRightParens.has(openParens[openParens.length - 1])
                ) {
                    // 最内层左括号缺少配对时，其尚未闭合的外层左括号也都缺少配对。
                    // 逐个按常规右括号处理，让隐式乘法先闭合；随后重新处理同一竖线。
                    currentToken = ')';
                    i -= 1;
                }
                const tokenInfo = Public.getTokenInfo(currentToken);
                let currentPush = currentToken;
                let closesAbsoluteValue = false;

                if (tokenInfo.isPrivate) {
                    // 像 'log' 这样的二元前缀函数后面必须跟 '('。
                    const position = inputOffsets[i];
                    throw new MathPlus._ExpressionSyntaxError(`[MathPlus] syntax error: Illegal input (${position}).`);
                }
                if (lastTokenInfo.parameters === 2 && lastTokenInfo.funcPlace === 'front' && currentPush !== '(') {
                    const position = inputOffsets[i];
                    throw new MathPlus._ExpressionSyntaxError(`[MathPlus] syntax error: A prefix binary function must be followed by a left parenthesis (${position}).`);
                }

                // --- 括号信息记录 ---
                if (currentPush === '(') {
                    openParens.push(i);
                    kh += 1;
                    if (absKhStack.length > 0) {
                        absKhStack[absKhStack.length - 1] += 1;
                    }
                } else if (currentPush === ')') {
                    openParens.pop();
                    kh -= 1;
                    if (absKhStack.length > 0) {
                        absKhStack[absKhStack.length - 1] -= 1;
                        if (absKhStack[absKhStack.length - 1] < 0) {
                            const position = inputOffsets[i];
                            throw new MathPlus._ExpressionSyntaxError(`[MathPlus] syntax error: Absolute value internal parentheses do not match (${position}).`);
                        }
                    }
                    if (kh < minKh) {
                        minKh = kh;
                    }
                }

                // --- 隐式乘法插入 ---
                if (lastTokenInfo.class === 'number' && tokenInfo.class === 'number') {
                    // 数字/常量、后缀函数和括号相邻时插入内部隐式乘法词元 `&`。
                    pushToken('&');
                } else if (
                    tokenInfo.funcPlace === 'front' &&
                    (lastTokenInfo.class === 'number' || lastTokenInfo.funcPlace === 'back')
                ) {
                    pushToken('&');
                } else if (lastTokenInfo.funcPlace === 'back' && tokenInfo.class === 'number') {
                    pushToken('&');
                } else if (
                    currentPush === '(' &&
                    (lastTokenInfo.class === 'number' || lastTokenInfo.funcPlace === 'back' || lastTokenInfo.token === ')')
                ) {
                    pushToken('&');
                } else if (
                    lastTokenInfo.token === ')' &&
                    (tokenInfo.class === 'number' || tokenInfo.funcPlace === 'front')
                ) {
                    pushToken('&');
                }

                // --- 处理正负号 ---
                if (
                    ['+', '-'].includes(currentPush) &&
                    !(
                        lastTokenInfo.class === 'number' ||
                        lastTokenInfo.funcPlace === 'back' ||
                        lastTokenInfo.token === ')'
                    )
                ) {
                    // 缺少左操作数的 `-` 转为内部一元负号 `N`；一元 `+` 可直接忽略。
                    if (currentPush === '+') {
                        continue;
                    }
                    currentPush = 'N';
                }

                // --- 处理绝对值 ---
                // `|...|` 转换为内部绝对值函数 `A(...)`，栈记录嵌套括号以识别闭合竖线。
                if (currentPush === '|') {
                    // 默认此处表示绝对值的开始。
                    currentPush = '(';
                    if (
                        absKhStack.length !== 0 &&
                        absKhStack[absKhStack.length - 1] === 0 &&
                        !['front', 'middle'].includes(lastTokenInfo.funcPlace) &&
                        !['(', ','].includes(lastTokenInfo.token)
                    ) {
                        closesAbsoluteValue = true;
                        currentPush = ')';
                        kh -= 1;
                        absKhStack.pop();
                    }
                    // 其余情况将 '|' 视为绝对值的开始
                    else if (
                        lastTokenInfo.class === 'number' ||
                        lastTokenInfo.token === ')' ||
                        lastTokenInfo.funcPlace === 'back'
                    ) {
                        pushToken('&');
                    }
                    if (currentPush === '(') {
                        absKhStack.push(0);
                        kh += 1;
                        pushToken('A');
                    }
                }

                // --- 隐式乘法添加括号逻辑 ---
                // 为了消除歧义。例如，`1/2x` 应该是 `1/(2&x)`。
                if (
                    (output[output.length - 1] === '&' || (output[output.length - 1] === 'A' && output[output.length - 2] === '&')) &&
                    implicitGroups[implicitGroups.length - 1]?.level !== scopeLevel
                ) {
                    const boundary = boundaryIndices.get(scopeLevel);
                    if (boundary !== undefined && output[boundary] !== '*' &&
                        Public.getTokenInfo(output[boundary]).priority <= orderOfTimes) {
                        implicitGroups.push({boundary, level: scopeLevel});
                    }
                }

                // 按转换后的一元负号判断边界，避免将函数负参数或负指数截断。
                const currentInfo = Public.getTokenInfo(currentPush);
                // 解决为隐式乘法添加的另一半括号
                while (implicitGroups.length > 0) {
                    const group = implicitGroups[implicitGroups.length - 1];
                    const hitBoundary =
                        (currentInfo.class === 'func' && currentInfo.priority > orderOfInvisibleTimes && kh === group.level) ||
                        (currentPush === ')' && kh < group.level) ||
                        (currentPush === ',' && kh === group.level);
                    if (!hitBoundary) {
                        break;
                    }
                    implicitGroups.pop();
                    if (currentPush === ')' || currentPush === ',' || currentInfo.priority >= orderOfTimes) {
                        openAfter[group.boundary] = (openAfter[group.boundary] || 0) + 1;
                        pushToken(')');
                    }
                }

                // 绝对值内的隐式乘法先补全右括号，再写入闭合竖线。
                if (closesAbsoluteValue) {
                    pushToken('|');
                }
                if (i + 1 !== input.length) {
                    lastTokenInfo = Public.getTokenInfo(currentPush);
                } else {
                    lastTokenInfo = {};
                }
                pushToken(currentPush);
                if (kh > scopeLevel) {
                    boundaryIndices.delete(kh);
                } else if (kh < scopeLevel) {
                    boundaryIndices.delete(scopeLevel);
                } else if (currentPush === ',') {
                    boundaryIndices.delete(scopeLevel);
                }
            }

            // 末尾仍打开的分组先登记左括号；右括号须等待内部缺失括号和绝对值补齐。
            for (const group of implicitGroups) {
                openAfter[group.boundary] = (openAfter[group.boundary] || 0) + 1;
            }

            const closeImplicitGroups = () => {
                while (implicitGroups[implicitGroups.length - 1]?.level === kh) {
                    output.push(')');
                    implicitGroups.pop();
                }
            };
            closeImplicitGroups();

            // 1) 展开隐式乘法延迟插入的 '('
            if (openAfter.length > 0) {
                const expanded = [];
                for (let i = 0; i < output.length; i++) {
                    expanded.push(output[i]);
                    for (let k = 0; k < (openAfter[i] || 0); k++) {
                        expanded.push('(');
                    }
                }
                output = expanded;
            }

            // 2) 一次性补齐缺失的左括号（替代 while 里的 ['(', ...output]）
            if (minKh < 0) {
                output = Array(-minKh).fill('(').concat(output);
                kh -= minKh;
                for (const group of implicitGroups) {
                    group.level -= minKh;
                }
            }

            const closeMissingParen = () => {
                output.push(')');
                kh -= 1;
                closeImplicitGroups();
            };
            // 3) 先补齐绝对值及其内部括号，再关闭包含它的隐式乘法分母。
            for (let i = absKhStack.length - 1; i >= 0; i--) {
                for (let j = 0; j < absKhStack[i]; j++) {
                    closeMissingParen();
                }
                output.push('|');
                closeMissingParen();
            }

            // 4) 关闭剩余未闭合的常规括号。
            while (kh > 0) {
                closeMissingParen();
            }

            return {tokens: output, lastTokenInfo};
        }

        /**
         * Pratt 解析：nud 读取操作数、括号和前缀函数，led 按绑定优先级读取中缀与后缀。
         * 使用显式调用帧代替递归，深层括号、前缀函数和右结合幂均不消耗 JS 调用栈。
         * @param {Iterable<string>} tokens - 按需补齐括号的词元流。
         * @returns {{expr:string,rpn:Array<object>}} 规范化表达式和逆波兰指令。
         * @private
         */
        static _compilePratt(tokens) {
            const reader = tokens[Symbol.iterator]();
            const output = [];
            const rpn = [];
            let current = reader.next();
            let currentInfo = Public.getTokenInfo(current.value);
            let depth = 0;
            let invalidLocalDepth = false;
            // 记录局部缺参，仍先保留既有的运算符、逗号和括号错误报告顺序。
            const validateDepth = (baseDepth, expected = 1) => {
                if (depth - baseDepth !== expected) {
                    invalidLocalDepth = true;
                }
            };
            const advance = () => {
                output.push(current.value);
                current = reader.next();
                currentInfo = Public.getTokenInfo(current.value);
            };
            const emitOperator = (info, hasComma = false) => {
                const {token, funcPlace, method, parameters} = info;
                if (funcPlace === 'front' && parameters === 2 && !hasComma) {
                    throw new MathPlus._ExpressionSyntaxError(`[MathPlus] syntax error: Missing comma in binary function ${token}.`);
                }
                if (depth < parameters) {
                    throw new MathPlus._ExpressionSyntaxError(`[MathPlus] syntax error: Insufficient parameters for function ${token}.`);
                }
                depth += 1 - parameters;
                rpn.push({token, method, parameters});
            };
            /**
             * 显式声明两类调用帧的字段，避免数组仅按初始根括号帧推断类型。
             * @typedef {object} PrattCompileFrame
             * @property {'group'|'expression'} kind - 调用帧类型。
             * @property {boolean} [root] - 是否为根括号帧。
             * @property {PrattCompileFrame} [owner] - 所属二元前缀函数帧。
             * @property {number} [argumentDepth] - 当前括号参数的起始栈深度。
             * @property {string} [state] - 表达式解析状态。
             * @property {number} [minBinding] - 最低绑定优先级。
             * @property {number} [baseDepth] - 表达式的起始栈深度。
             * @property {object} [operator] - 待读取参数的运算符信息。
             * @property {boolean} [hasComma] - 是否已读取二元函数的逗号。
             */
            /** @type {PrattCompileFrame[]} */
            const frames = [{kind: 'group', root: true, argumentDepth: 0}];
            const expression = (minBinding, owner) => {
                frames.push({kind: 'expression', state: 'start', minBinding, owner, baseDepth: depth});
            };

            while (frames.length > 0) {
                const frame = frames[frames.length - 1];
                const token = current.value;
                const info = currentInfo;
                if (frame.kind === 'group') {
                    if (token === '|') {
                        // 竖线是显示标记，绝对值由内部 A(...) 指令执行。
                        advance();
                    } else if (token === ',') {
                        if (!frame.owner || frame.owner.hasComma) {
                            throw new MathPlus._ExpressionSyntaxError('[MathPlus] syntax error: Commas mismatch or incorrect position.');
                        }
                        validateDepth(frame.argumentDepth);
                        frame.argumentDepth = depth;
                        frame.owner.hasComma = true;
                        advance();
                    } else if (token === ')' || current.done) {
                        if (!!frame.root !== current.done) {
                            throw new MathPlus._ExpressionSyntaxError('[MathPlus] syntax error: The parentheses do not match.');
                        }
                        validateDepth(frame.argumentDepth);
                        if (token === ')') {
                            advance();
                        }
                        frames.pop();
                    } else {
                        expression(-Infinity);
                    }
                    continue;
                }

                if (frame.state === 'prefix' || frame.state === 'infix') {
                    emitOperator(frame.operator, frame.hasComma);
                    frame.state = 'loop';
                } else if (frame.state === 'atom') {
                    frame.state = 'loop';
                }

                if (frame.state === 'start') {
                    if (info?.class === 'number') {
                        rpn.push({operand: token});
                        depth++;
                        advance();
                        frame.state = 'loop';
                        continue;
                    }
                    if (token === '(') {
                        frame.state = 'atom';
                        frames.push({kind: 'group', owner: frame.owner, argumentDepth: depth});
                        advance();
                        continue;
                    }
                    if (info?.funcPlace === 'front') {
                        frame.operator = info;
                        frame.state = 'prefix';
                        advance();
                        expression(-info.priority, info.parameters === 2 ? frame : undefined);
                        continue;
                    }
                    frame.state = 'loop';
                }

                if (info?.funcPlace === 'front' || info?.class === 'number' || token === '(') {
                    invalidLocalDepth = true;
                    frame.state = 'atom';
                    expression(frame.minBinding);
                    continue;
                }
                if (info?.class === 'func') {
                    // 配置中的 priority 越小越强，Pratt 的绑定值越大越强。
                    const binding = -info.priority;
                    if (binding >= frame.minBinding) {
                        advance();
                        if (info.funcPlace === 'back') {
                            emitOperator(info);
                        } else {
                            frame.operator = info;
                            frame.state = 'infix';
                            expression(binding + (info.associativity === 'left' ? 1 : 0));
                        }
                        continue;
                    }
                }
                validateDepth(frame.baseDepth, frame.owner ? 2 : 1);
                frames.pop();
            }

            if (depth !== 1 || invalidLocalDepth) {
                throw new MathPlus._ExpressionSyntaxError('[MathPlus] syntax error: The final stack should have exactly one value.');
            }
            const expr = output.join('').replaceAll('A(', '|').replaceAll('|)', '|')
                .replaceAll('&', '[cdot]').replaceAll('N', '-');
            return {expr, rpn};
        }

        /**
         * 按绑定边界按需提供显式词元，保留省略括号时的既有显示约定。
         * 尚未确定作用范围的函数和幂只缓存在当前读取器内，不修改源词元。
         * @param {{tokens:string[],lastTokenInfo:object}} source - 宽松输入规范化后的词元及末态。
         * @yields {string} 已补齐函数和幂括号的词元。
         * @private
         */
        static* _prattTokenStream({tokens, lastTokenInfo}) {
            const prefixPriority = Public.getTokenInfo('sin').priority;
            const powerPriority = Public.getTokenInfo('^').priority;
            const scopes = new Map();
            let level = 0;
            let pending = 0;
            let order = 0;
            let absoluteEnd = false;
            let buffer = [];
            // 保留尾随一元 + 后末态仍指向函数或幂时的边界行为。
            let tail = {order: -1};

            const append = (token) => {
                const entry = {token, order: order++, opens: 0};
                tail.next = entry;
                tail = entry;
                buffer.push(entry);
            };
            const take = (scope, key) => {
                const entries = scope[key];
                scope[key] = [];
                pending -= entries.length;
                return entries;
            };
            const skipLastPower = (scope) => {
                const a = scope.power.at(-1);
                const b = scope.powerCertain.at(-1);
                const aOrder = a?.order ?? -1;
                const bOrder = b?.order ?? -1;
                if (aOrder !== -1 || bOrder !== -1) {
                    (aOrder > bOrder ? scope.power : scope.powerCertain).pop();
                    pending--;
                }
            };
            const close = (entries, force = false) => {
                for (const entry of entries) {
                    if (force || entry.next?.token !== '(' || tail.token !== ')') {
                        entry.opens = (entry.opens || 0) + 1;
                        append(')');
                    }
                }
            };
            for (const token of tokens) {
                if (token === '|') {
                    absoluteEnd = true;
                    continue;
                }
                const info = Public.getTokenInfo(token);
                if (token === '(') {
                    level++;
                }
                const operatorBoundary = info.class === 'func' && info.funcPlace !== 'front';
                const delimiter = token === ',' || token === ')';
                const scope = scopes.get(level);

                if (scope && (operatorBoundary || delimiter)) {
                    // 显式括号后的高优先级后缀会延长幂的作用范围。
                    if (
                        ((info.priority > prefixPriority || delimiter) && scope.prefixCertain.length) ||
                        ((info.priority > powerPriority || delimiter) && scope.powerCertain.length)
                    ) {
                        if (scope.powerCertain.length) {
                            skipLastPower(scope);
                        }
                        close([
                            ...take(scope, 'prefix'), ...take(scope, 'prefixCertain'),
                            ...take(scope, 'power'), ...take(scope, 'powerCertain')
                        ], true);
                    }
                    if (info.priority > prefixPriority) {
                        close(take(scope, 'prefix'));
                    } else if (info.priority < prefixPriority) {
                        const entries = take(scope, 'prefix');
                        for (const entry of entries) {
                            scope.prefixCertain.push(entry);
                        }
                        pending += entries.length;
                    }
                    if (info.priority > powerPriority && scope.power.length) {
                        skipLastPower(scope);
                        close([...take(scope, 'power'), ...take(scope, 'powerCertain')]);
                    } else if (info.priority < powerPriority) {
                        const entries = take(scope, 'power');
                        for (const entry of entries) {
                            scope.powerCertain.push(entry);
                        }
                        pending += entries.length;
                    }
                }
                if (scope && !scope.prefix.length && !scope.prefixCertain.length &&
                    !scope.power.length && !scope.powerCertain.length) {
                    scopes.delete(level);
                }

                if (token === ')') {
                    level--;
                }
                if (lastTokenInfo.needKh) {
                    const ownerLevel = token === '(' ? level - 1 : level;
                    let owner = scopes.get(ownerLevel);
                    if (!owner) {
                        // Certain 保存遇到更高优先级运算后必须补齐括号的作用域。
                        owner = {prefix: [], prefixCertain: [], power: [], powerCertain: []};
                        scopes.set(ownerLevel, owner);
                    }
                    owner[lastTokenInfo.token === '^' ? 'power' : 'prefix'].push(tail);
                    pending++;
                }
                if (absoluteEnd) {
                    absoluteEnd = false;
                    append('|');
                }
                lastTokenInfo = info;
                append(token);
                // 没有待定作用域时即可交给 Pratt 消费；末尾函数还要等待下一词元。
                if (pending === 0 && !info.needKh) {
                    for (const entry of buffer) {
                        yield entry.token;
                        for (let i = 0; i < entry.opens; i++) {
                            yield '(';
                        }
                    }
                    buffer = [];
                }
            }

            const remaining = [];
            for (const scope of scopes.values()) {
                for (const key of ['prefix', 'prefixCertain', 'power', 'powerCertain']) {
                    for (const entry of scope[key]) {
                        remaining.push({
                            entry,
                            power: key.startsWith('power'),
                            certain: key.endsWith('Certain')
                        });
                    }
                }
            }
            remaining.sort((a, b) => b.entry.order - a.entry.order);
            let lastPower = true;
            for (const {entry, power, certain} of remaining) {
                if (power && lastPower) {
                    lastPower = false;
                } else {
                    close([entry], certain);
                }
            }
            for (const entry of buffer) {
                yield entry.token;
                for (let i = 0; i < entry.opens; i++) {
                    yield '(';
                }
            }
        }

        /**
         * 相消残差与精确小量相加减后，若结果也会被去噪，保留精确项供上限处判定。
         * 仅配置了 fallback 的运算传递候选值，不改变原始求值结果。
         * @private
         */
        static _operandFallback(method, {rightTerm}, a, b, result, fallbacks) {
            if (fallbacks) {
                const left = fallbacks.get(a);
                const right = fallbacks.get(b);
                if (left || right) {
                    return MathPlus[method](left ?? a, right ?? b);
                }
            }
            if (!rightTerm || !a.onlyReal || !b.onlyReal ||
                a.re.noiseMag === b.re.noiseMag || a.isZero() || b.isZero() || Public.cleanNoise(result.re) === result.re) {
                return;
            }
            if (a.re.noiseMag === -Infinity && Public.cleanNoise(b.re) !== b.re) {
                return a;
            }
            if (b.re.noiseMag === -Infinity && Public.cleanNoise(a.re) !== a.re) {
                return rightTerm(b);
            }
        }

        /**
         * 只在去噪将改变零点、支割线或整数极点判断时复算该操作数。
         * 复算仍落在噪声内时保留原值，交由具体入口按原精度判定。
         * @private
         */
        static _verifyOperand(value, rpn, context, {
            end = rpn.length,
            left = false,
            checkPole = false,
            fallback
        } = {}) {
            const acc = value.acc;
            const checkAcc = Math.min(acc * 2, CalcConfig.MAX_GLOBAL_CALC_ACCURACY);
            // 到达上限后只使用本轮求值中保留的精确小量，不再重算或修正其他分量。
            if (checkAcc <= acc) {
                if (!fallback) {
                    return value;
                }
                const re = Public.cleanNoise(value.re) !== value.re ? fallback.re : value.re;
                const im = Public.cleanNoise(value.im) !== value.im ? fallback.im : value.im;
                return re === value.re && im === value.im ? value : new ComplexNumber([re, im], {acc});
            }
            const cleaned = Public.cleanNoise(value);
            const nearPole = checkPole && cleaned.onlyReal
                && cleaned.re.isNegative() && MathPlus._correctRoundingInput(cleaned) !== cleaned;
            if (cleaned === value && !nearPole) {
                return value;
            }

            // 逆向按参数个数找出完整子表达式，二元运算的左参数需先跨过右参数。
            const operandStart = limit => {
                let needed = 1;
                while (needed > 0) {
                    needed += (rpn[--limit].parameters ?? 0) - 1;
                }
                return limit;
            };
            if (left) {
                end = operandStart(end);
            }
            const start = operandStart(end);
            if (start === end - 1) {
                return value;
            }

            // 最多翻倍至全局上限，复核过程中不再递归升精。
            const checked = Public.cleanNoise(MathPlus.evalRPN(
                rpn.slice(start, end), {...context, acc: checkAcc}, false
            ));
            const recover = part => cleaned[part].isZero() && !value[part].isZero() && !checked[part].isZero()
                                    ? checked[part] : value[part];
            let re = recover('re');
            if (nearPole) {
                // 降回目标精度时按实际舍入差记录噪声，避免通用的半个末位误差再次吸附到整数。
                const rounded = new BigNumber(checked.re, {acc});
                const difference = MathPlus.realMinus(checked.re, new BigNumber(rounded, {acc: checked.acc}));
                re = new BigNumber(rounded.valueOf(), {
                    noiseMag: Math.max(checked.re.noiseMag, BigNumber.getMag(difference))
                });
            }
            const im = recover('im');
            return re === value.re && im === value.im ? value : new ComplexNumber([re, im], {acc});
        }

        /** 分析输入的整条表达式及其内部操作数共用同一复核开关。 */
        static _analysisInput(rpn, context, verify = true) {
            const value = MathPlus.evalRPN(rpn, context, verify);
            return verify ? MathPlus._verifyOperand(value, rpn, context) : value;
        }

        /**
         * 在指定上下文中执行已编译的逆波兰指令。
         *
         * @param {Array<object>} rpn - `MathPlus.compile` 返回的指令序列。
         * @param {object} [context={}] - 本次求值的变量、函数和精度上下文。
         * @param {string|number|bigint|BigNumber|ComplexNumber|Array} [context.unknown] - 用于替换 `[x]` 的数值。
         * @param {string|{expr:string,rpn:Array<object>}} [context.f] - `f` 的表达式或编译结果。
         * @param {string|{expr:string,rpn:Array<object>}} [context.g] - `g` 的表达式或编译结果。
         * @param {number} [context.acc=CalcConfig.globalCalcAccuracy] - 解析操作数与自定义函数时采用的有效位数。
         * @param {boolean} [verify=true] - 是否对可疑操作数升精复核，传递给嵌套的自定义函数。
         * @returns {ComplexNumber} 表达式的数值。
         * @throws {Error} 变量或函数未定义、发生循环调用或运算失败时抛出。
         */
        static evalRPN(rpn, context = {}, verify = true) {
            const {unknown, f, g, acc = CalcConfig.globalCalcAccuracy} = context;
            const stack = [];
            const atLimit = verify && acc >= CalcConfig.MAX_GLOBAL_CALC_ACCURACY;
            let fallbacks;
            for (let i = 0; i < rpn.length; i++) {
                const {operand, token, method, parameters} = rpn[i];
                if (method === undefined) {
                    switch (operand) {
                        case '[pi]':
                            // 常量本身也是近似值，须让整数倍角度继承其相位误差。
                            stack.push(new ComplexNumber(BigNumber.approximateConstant(CalcConfig.constants.pi, acc)));
                            break;
                        case '[e]':
                            stack.push(new ComplexNumber(BigNumber.approximateConstant(CalcConfig.constants.e, acc)));
                            break;
                        case '[i]':
                            stack.push(new ComplexNumber([[0, 0n, acc], [0, 1n, acc]]));
                            break;
                        case '[x]':
                            if (unknown === undefined) {
                                throw new Error('[MathPlus] input error: x is undefined.');
                            }
                            stack.push(MathPlus._complexInput(unknown, acc));
                            break;
                        default:
                            stack.push(MathPlus._complexInput(operand, acc));
                    }
                    continue;
                }

                const {checkLeft, check, custom, fallback} = Public.getTokenInfo(token);
                let b = stack.pop();
                let a = parameters === 2 ? stack.pop() : undefined;
                if (verify && checkLeft) {
                    a = MathPlus._verifyOperand(a, rpn, context, {
                        end: i,
                        left: true,
                        fallback: fallbacks?.get(a)
                    });
                }
                if (check) {
                    const rule = MathPlus._operandChecks[check];
                    if (verify && (!rule.when || rule.when(a, b))) {
                        b = MathPlus._verifyOperand(b, rpn, context, {
                            end: i,
                            checkPole: rule.checkPole,
                            fallback: fallbacks?.get(b)
                        });
                    }
                    if (rule.clean) {
                        b = Public.cleanNoise(b);
                    }
                }
                if (custom) {
                    stack.push(MathPlus[method](token, {f, g}, b, acc, verify));
                } else {
                    const result = parameters === 2 ? MathPlus[method](a, b) : MathPlus[method](b);
                    if (atLimit && fallback) {
                        const rule = MathPlus._operandFallbacks[fallback];
                        const candidate = MathPlus._operandFallback(method, rule, a, b, result, fallbacks);
                        if (candidate) {
                            fallbacks ??= new WeakMap();
                            fallbacks.set(result, candidate);
                        }
                    }
                    stack.push(result);
                }
            }
            return MathPlus._complexInput(stack[0], acc);
        }

        /**
         * 规范化表达式并生成已校验的逆波兰指令。
         * 字符串操作数在求值时按上下文绑定，可跨变量、函数和精度复用同一编译结果。
         *
         * @param {string|number|bigint|ComplexNumber|BigNumber} expr - 内部表达式或数值。
         * @param {object} [options={}] - 数值输入的规范化选项。
         * @param {number} [options.acc=CalcConfig.globalCalcAccuracy] - 数值输入格式化前的有效位数。
         * @returns {{expr:string,rpn:Array<{operand:string|number|bigint|ComplexNumber|BigNumber}|{token:string,method:string,parameters:number}>}}
         *   `expr` 是规范化表达式；`rpn` 中的操作数入栈，运算指令按 `parameters` 取出操作数并调用 `method`。
         *   非字符串数值保留原操作数；`acc` 仅用于生成其回显文本，不绑定后续求值精度。
         * @throws {SyntaxError} 字符串含非法词元、分隔符错位或求值栈深度不符合语法时抛出，错误名为 `ExpressionSyntaxError`。
         * @throws {Error} 输入类型不受支持或数值输入无法格式化时抛出。
         */
        static compile(expr, {acc = CalcConfig.globalCalcAccuracy} = {}) {
            const inputType = Public.typeOf(expr);
            if (['number', 'bigint', 'complexnumber', 'bignumber'].includes(inputType)) {
                const val = MathPlus._complexInput(expr, acc);
                return {expr: val.toString(), rpn: [{operand: expr}]};
            }
            if (inputType !== 'string') {
                throw new Error('[MathPlus] Disallowed input type.');
            }

            if (expr === '') {
                throw new MathPlus._ExpressionSyntaxError('[MathPlus] syntax error: Input is empty.');
            }

            return MathPlus._compilePratt(MathPlus._prattTokenStream(MathPlus._normalizeExpressionTokens(expr)));
        }

        /**
         * 编译表达式并在指定变量、函数及精度上下文中求值。
         *
         * @param {string|number|bigint|ComplexNumber|BigNumber} expr - 要解析的内部数学表达式；非字符串数值
         *   作为单个操作数参与求值。表达式可包含 `[x]`、`f`、`g` 以及 `TokenConfig` 注册的函数。
         * @param {object} [options={}] - 本次求值上下文；向嵌套函数传递，不修改全局配置。
         * @param {string|number|bigint|ComplexNumber|BigNumber} [options.unknown] - 代入 `[x]` 的值；
         *   表达式实际引用 `[x]` 而该项缺失时会按未定义变量处理。
         * @param {string|{expr:string,rpn:Array<object>}} [options.f] - `f` 的函数体或编译结果；可包含 `[x]`
         *   并调用 `g`；只提供 `g` 时，`f` 仍保持未定义。
         * @param {string|{expr:string,rpn:Array<object>}} [options.g] - `g` 的函数体或编译结果；与 `f` 一同传入时
         *   支持调用另一函数；求值时移除已进入的函数绑定，阻止循环调用。
         * @param {'calc'|'syntaxCheck'} [options.mode='calc'] - `calc` 执行运算并返回数值；`syntaxCheck`
         *   只验证和规范化表达式，不应依赖其数值结果。
         * @param {number} [options.acc=CalcConfig.globalCalcAccuracy] - 本次解析及所有嵌套运算使用的正整数
         *   有效位数；不会改写 `CalcConfig.globalCalcAccuracy`。
         * @returns {[ComplexNumber, string]} 二元组：第 0 项是表达式值；字符串在 `syntaxCheck` 模式下
         *   返回指定精度的零占位，直接传入的数值仍返回其数值。第 1 项是补全隐式结构后的内部表达式。
         * @throws {Error} 语法、词元或计算无效时抛出。
         */
        static calc(expr, {unknown, f, g, mode = 'calc', acc = CalcConfig.globalCalcAccuracy} = {}) {
            const compiled = MathPlus.compile(expr, {acc});
            const result = mode === 'calc' || Public.typeOf(expr) !== 'string'
                           ? MathPlus.evalRPN(compiled.rpn, {unknown, f, g, acc})
                           : new ComplexNumber([0, 0n, acc]);
            return [result, compiled.expr];
        }
    }

    /**
     * 单组样本的描述性统计字段。
     *
     * @typedef {object} StatisticsSummary
     * @property {string} average - 算术平均值的格式化字符串。
     * @property {string} sum - 样本和 `Σxᵢ` 的格式化字符串。
     * @property {string} sum2 - 平方和 `Σxᵢ²` 的格式化字符串。
     * @property {string} populationStandardDeviation - 总体标准差 `sqrt(Σ(xᵢ-x̄)²/n)`。
     * @property {string|'error'} sampleStandardDeviation - 样本标准差；样本量为 1 时为 `error`。
     * @property {string} max - 按实数大小比较得到的最大值。
     * @property {string} min - 按实数大小比较得到的最小值。
     */

    /**
     * 单个回归模型的输出结构。
     *
     * @typedef {object} RegressionModelResult
     * @property {Array<string|'error'>} parameter - 按模型表达式顺序排列的参数；
     *   二参数模型为 `[a,b]`，二次模型为 `[a,b,c]`。无法求解的参数逐项使用 `error`。
     * @property {string|'error'} regressionEquation - 按显示精度格式化的回归方程。
     * @property {string|'error'} [exportEquation] - 请求导出时生成的函数表达式，供后续计算使用。
     * @property {string|'error'} R2 - 在原始因变量量纲上计算并格式化的决定系数。
     * @property {'linear'|'square'|'ln'|'exp'|'abx'|'axb'|'reciprocal'} model - 模型标识，
     *   与统计结果对象中的属性名一致。
     */

    /**
     * 两组配对样本的完整统计与回归结果。
     *
     * @typedef {object} StatisticsAnalysisResult
     * @property {string} n - 样本对数量的十进制整数字符串。
     * @property {string} averageA - A 组均值。
     * @property {string} sumA - A 组样本和。
     * @property {string} sum2A - A 组平方和。
     * @property {string} populationStandardDeviationA - A 组总体标准差。
     * @property {string|'error'} sampleStandardDeviationA - A 组样本标准差。
     * @property {string} maxA - A 组最大值。
     * @property {string} minA - A 组最小值。
     * @property {string} averageB - B 组均值。
     * @property {string} sumB - B 组样本和。
     * @property {string} sum2B - B 组平方和。
     * @property {string} populationStandardDeviationB - B 组总体标准差。
     * @property {string|'error'} sampleStandardDeviationB - B 组样本标准差。
     * @property {string} maxB - B 组最大值。
     * @property {string} minB - B 组最小值。
     * @property {string} dotAB - 点积 `ΣAᵢBᵢ`。
     * @property {string} dotA2B - 加权点积 `ΣAᵢ²Bᵢ`。
     * @property {string} totalCovariance - 总体协方差。
     * @property {string|'error'} sampleCovariance - 样本协方差；样本量为 1 时为 `error`。
     * @property {string|'error'} r - 皮尔逊相关系数；任一组方差为零时为 `error`。
     * @property {'linear'|'square'|'ln'|'exp'|'abx'|'axb'|'reciprocal'} bestModel - 可计算模型中
     *   R² 最大者；全部模型不可比较时保留 `linear` 作为 UI 缺省选择。
     * @property {RegressionModelResult} linear - 线性模型 `y=a+bx`。
     * @property {RegressionModelResult} square - 二次模型 `y=a+bx+cx²`。
     * @property {RegressionModelResult} ln - 对数模型 `y=a+b ln(x)`。
     * @property {RegressionModelResult} exp - 自然指数模型 `y=a exp(bx)`。
     * @property {RegressionModelResult} abx - 一般指数模型 `y=a b^x`。
     * @property {RegressionModelResult} axb - 幂模型 `y=a x^b`。
     * @property {RegressionModelResult} reciprocal - 反比例模型 `y=a+b/x`。
     */

    /**
     * 提供统计计算和回归分析。
     *
     * @class StatisticsTools
     */
    class StatisticsTools {
        /**
         * 阻止实例化静态工具类。
         *
         * @throws {Error} 始终抛出。
         */
        constructor() {
            throw new Error('[StatisticsTools] StatisticsTools is a static class and should not be instantiated.');
        }

        /**
         * 计算一个数值列表的总和与平均值。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 非空数值样本；每项会转换为新的
         *   `ComplexNumber` 后累加，原数组及其中的实例均不修改。空数组没有可定义的平均值。
         * @returns {{sum:ComplexNumber,average:ComplexNumber}} 两个高精度值：`sum` 为顺序累加的样本和，
         *   `average` 为 `sum / list.length`；两者是独立的新实例，不引用输入元素。
         */
        static _averageAndSum(list) {
            let sum = new ComplexNumber(0);
            for (let i = 0; i < list.length; i++) {
                sum = MathPlus.plus(list[i], sum);
            }
            return {
                sum: sum,
                average: MathPlus.divide(sum, list.length)
            };
        }

        /**
         * @typedef {object} CenteredSamples
         * @property {ComplexNumber} origin - 用于回归平移的首项。
         * @property {ComplexNumber[]} offsets - 相对首项的偏移量。
         * @property {ComplexNumber} sum - 原始样本和。
         * @property {ComplexNumber} average - 原始样本均值。
         * @property {ComplexNumber[]} deviations - 统计量共用的中心化离差。
         * @property {ComplexNumber} ssTot - 离差平方和。
         */

        /**
         * 在偏移量上求均值，避免大坐标下均值的舍入误差传入离差。
         * 跨零样本没有共同的大偏移，直接中心化可避免减去大首项时丢失小样本。
         *
         * @private
         * @param {ComplexNumber[]} list - 非空实数样本。
         * @param {{positive:boolean, negative:boolean}} states - 样本的正负分布。
         * @returns {CenteredSamples} 统计与回归共用的中间结果。
         */
        static _centerSamples(list, states) {
            const origin = list[0];
            const offsets = this._changeInner(list, (x) => MathPlus.minus(x, origin));
            const {sum, average} = this._averageAndSum(list);
            const values = origin.isZero() || (states.positive && states.negative) ? list : offsets;
            const center = values === list ? average : this._averageAndSum(offsets).average;
            const deviations = this._changeInner(values, (x) => Public.zeroCorrect(MathPlus.minus(x, center)));
            return {origin, offsets, sum, average, deviations, ssTot: this._dotProduct(deviations, deviations)};
        }

        /**
         * 同一列的离差平方和给出方差，两列的离差积和给出协方差。
         * @private
         * @param {ComplexNumber} sum - 离差平方和或离差积和。
         * @param {number} n - 观测对数。
         * @returns {[ComplexNumber, ComplexNumber|'error']} 总体值及样本值。
         */
        static _populationAndSample(sum, n) {
            return [MathPlus.divide(sum, n), n === 1 ? 'error' : MathPlus.divide(sum, n - 1)];
        }

        /**
         * 用离差积和直接计算皮尔逊相关系数，约去协方差和两列方差的公共分母。
         * @private
         * @param {ComplexNumber} sumAB - 配对离差积和。
         * @param {ComplexNumber} sumAA - 第一列离差平方和。
         * @param {ComplexNumber} sumBB - 第二列离差平方和。
         * @returns {ComplexNumber|'error'} 任一列为常量时相关系数无定义。
         */
        static _correlationCoefficient(sumAB, sumAA, sumBB) {
            if (sumAA.isZero() || sumBB.isZero()) {
                return 'error';
            }
            const r = MathPlus.divide(sumAB, MathPlus.sqrt(MathPlus.times(sumAA, sumBB)));
            // 全精度输出时，开方舍入可能使最后一位越界。仅修正自身噪声可解释的越界量。
            const excess = MathPlus.minus(MathPlus.abs(r), 1);
            return excess.re.isPositive() && Public.cleanNoise(excess).isZero() ? MathPlus.sgn(r) : r;
        }

        /**
         * (内部辅助方法) 计算两个数值向量（列表）的点积（内积）。
         * 点积的计算方式为对应元素相乘后再求和。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} listA - 第一个向量；元素按索引与 `listB` 配对。
         * @param {Array<ComplexNumber|string|number>} listB - 第二个等长向量；本私有方法不补零也不做
         *   长度校验，调用方必须先保证长度一致。
         * @returns {ComplexNumber} 两个向量的点积，以 ComplexNumber 实例形式返回。
         */
        static _dotProduct(listA, listB) {
            let sum = new ComplexNumber(0);
            for (let i = 0; i < listA.length; i++) {
                sum = MathPlus.plus(MathPlus.times(listA[i], listB[i]), sum);
            }
            return sum;
        }

        /**
         * 对一个数值列表中的每个元素应用一个指定的回调函数。
         * 此方法的功能类似于数组的 `map` 方法，但确保结果是 ComplexNumber 实例的数组。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 要遍历的源数组；保持元素顺序且不原地修改。
         * @param {function(ComplexNumber|string|number): ComplexNumber} func - 同步变换函数，对数组中的每个元素使用 func()；
         * @returns {Array<ComplexNumber>} 一个包含变换后结果的新数组，其中每个元素都是 ComplexNumber 实例。
         */
        static _changeInner(list, func) {
            const result = [];
            for (let i = 0; i < list.length; i++) {
                result.push(func(list[i]));
            }
            return result;
        }

        /**
         * 在一个数值列表中查找最大值和最小值。
         * 注意：此方法主要基于数值的实部进行比较。对于复数，其虚部在比较中被忽略。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 需要进行查找的数值数组。
         * @returns {{max:ComplexNumber,min:ComplexNumber}} 按实部比较得到的两个新实例；`max`、`min`
         *   初始都复制首项，实部相等时保留先出现者，虚部不参与大小判断。
         */
        static _getMaxAndMin(list) {
            const result = {};
            result.max = new ComplexNumber(list[0]);
            result.min = new ComplexNumber(list[0]);
            for (let i = 1; i < list.length; i++) {
                const currentI = new ComplexNumber(list[i]);
                if (MathPlus.minus(result.max, currentI).re.isNegative()) {
                    result.max = currentI;
                } else if (MathPlus.minus(currentI, result.min).re.isNegative()) {
                    result.min = currentI;
                }
            }
            return result;
        }

        /**
         * 计算一个数值列表中每个元素的绝对值（模）。
         * 此方法的功能类似于 `list.map((item) => MathPlus.abs(item))`。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 需要计算绝对值的数值数组。
         * @returns {Array<ComplexNumber>} 一个新的数组，其中包含原始列表中每个元素的绝对值。
         */
        static _getAbsList(list) {
            const result = [];
            for (let i = 0; i < list.length; i++) {
                result.push(MathPlus.abs(list[i]));
            }
            return result;
        }

        /**
         * 检查一个数值列表，以确定其中是否包含正数、负数或零值。
         * 此方法仅检查数值的实部来判断其符号。它用于快速了解数据集的符号构成，
         * 例如，在对数回归中，所有自变量都必须为正。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 需要检查的数值数组。
         * @returns {{positive: boolean, zero: boolean, negative: boolean}} 一个对象，
         * 其属性 (`positive`, `zero`, `negative`) 指示是否在列表中找到了相应类型的数值。
         * 如果找到了，对应属性为 `true` ，否则为 `false`。
         */
        static _getListInfo(list) {
            const result = {
                positive: false,
                zero: false,
                negative: false
            };

            for (let i = 0; i < list.length; i++) {
                const currentCheck = new ComplexNumber(list[i]);
                if (currentCheck.re.isPositive()) {
                    result.positive = true;
                } else if (currentCheck.re.isZero()) {
                    result.zero = true;
                } else {
                    result.negative = true;
                }
            }
            return result;
        }

        /**
         * 使用 Householder QR 分解求解指定阶数的实数最小二乘多项式。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} listA - 自变量样本 `xᵢ`；与 `listB` 等长，
         *   仅接受实数，至少需要 `power + 1` 个观测点才能建立满列秩设计矩阵。
         * @param {Array<ComplexNumber|string|number>} listB - 与 `xᵢ` 同索引的实数因变量样本 `yᵢ`。
         * @param {number} power - 非负整数多项式阶数；结果包含 `power + 1` 个从常数项到最高次项的系数。
         * @param {number} [acc] - 拟合使用的工作精度，默认沿用样本精度。
         * @returns {Array<ComplexNumber>} 长度为 `power + 1` 的最小二乘系数 `[a₀,a₁,…]`，
         *   按常数项到最高次项排列，使预测式为 `a₀ + a₁x + …`。
         * @throws {Error} 数据不足、长度不一致、包含复数或设计矩阵不满列秩时抛出。
         */
        static _regressionAnalysis(listA, listB, power, acc) {
            if (listA.length <= power) {
                throw new Error('[StatisticsTools] Insufficient number of parameters.');
            }
            if (listA.length !== listB.length) {
                throw new Error('[StatisticsTools] Data mismatch.');
            }

            const n = listA.length;
            const m = power + 1;
            const matrix = [];
            const zero = new BigNumber(0, {acc});
            const one = new BigNumber(1, {acc});
            const columnScales = Array(m).fill(zero);
            const {realPlus: plus, realMinus: minus, realTimes: times, realDivide: divide} = MathPlus;

            // 递推构造 [1, x, …, x^power | y] 副本，直接分解设计矩阵，避免条件数平方。
            for (let i = 0; i < n; i++) {
                const x = new ComplexNumber(listA[i], {acc});
                const y = new ComplexNumber(listB[i], {acc});
                if (!x.onlyReal || !y.onlyReal) {
                    throw new Error('[StatisticsTools] Complex number appear in the input.');
                }
                const row = [one];
                for (let j = 1; j < m; j++) {
                    row.push(times(row[j - 1], x.re));
                }
                for (let j = 0; j < m; j++) {
                    const abs = row[j].isNegative() ? MathPlus.oppositeNumber(row[j]) : row[j];
                    if (minus(abs, columnScales[j]).isPositive()) {
                        columnScales[j] = abs;
                    }
                }
                row.push(y.re);
                matrix.push(row);
            }

            for (let k = 0; k < m; k++) {
                let normSquared = zero;
                for (let i = k; i < n; i++) {
                    normSquared = plus(normSquared, times(matrix[i][k], matrix[i][k]));
                }
                const norm = MathPlus.sqrt(normSquared).re;
                // 各列使用自身原始尺度判秩，避免不同次幂的量级差误判小列为零。
                if (norm.isZero() || Public.zeroCorrect(norm, columnScales[k]).isZero()) {
                    throw new Error('[StatisticsTools] The system of equations has no unique solution.');
                }

                // 对角元取与列首相反的符号，避免构造反射向量时发生相消；向量首项归一为 1。
                const first = matrix[k][k];
                const diagonal = first.isNegative() ? norm : MathPlus.oppositeNumber(norm);
                const head = minus(first, diagonal);
                const reflector = [one];
                for (let i = k + 1; i < n; i++) {
                    reflector.push(divide(matrix[i][k], head));
                }
                const tau = divide(minus(diagonal, first), diagonal);

                // 同时对剩余设计列和 y 应用 H = I - tau*v*v^T，无需显式构造 Q。
                for (let j = k + 1; j <= m; j++) {
                    let projection = matrix[k][j];
                    for (let i = k + 1; i < n; i++) {
                        projection = plus(projection, times(reflector[i - k], matrix[i][j]));
                    }
                    const factor = times(tau, projection);
                    matrix[k][j] = minus(matrix[k][j], factor);
                    for (let i = k + 1; i < n; i++) {
                        matrix[i][j] = minus(matrix[i][j], times(reflector[i - k], factor));
                    }
                }
                matrix[k][k] = diagonal;
                for (let i = k + 1; i < n; i++) {
                    matrix[i][k] = zero;
                }
            }

            // 对 R*a = Q^T*y 的前 m 行回代，保持系数按升幂排列。
            const solution = new Array(m);
            for (let i = m - 1; i >= 0; i--) {
                let value = matrix[i][m];
                for (let j = i + 1; j < m; j++) {
                    value = minus(value, times(matrix[i][j], solution[j].re));
                }
                solution[i] = new ComplexNumber(divide(value, matrix[i][i]));
            }
            return solution;
        }

        /**
         * 按 `1 - SS_res / SS_tot` 计算回归模型的决定系数 R²。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} listA - 传入预测函数的自变量样本。
         * @param {Array<ComplexNumber|string|number>} listB - 与 `listA` 等长的真实观测值，用于计算残差平方和。
         * @param {function(ComplexNumber|string|number): ComplexNumber} func - 同步预测函数；对每个 `xᵢ`
         *   返回对应 `ŷᵢ`。常量数据导致 `SS_tot = 0` 时，R² 不可定义。
         * @param {ComplexNumber} ssTot - 因变量的离差平方和，各模型共用。
         * @returns {ComplexNumber} 决定系数。
         */
        static _calcR2(listA, listB, func, ssTot) {
            const n = listA.length;
            let numerator = new ComplexNumber(0);

            for (let i = 0; i < n; i++) {
                const addNumerator = MathPlus.minus(listB[i], func(listA[i]));
                numerator = MathPlus.plus(
                    numerator,
                    MathPlus.times(addNumerator, addNumerator)
                );
            }

            return MathPlus.minus(1, MathPlus.divide(numerator, ssTot));
        }

        /**
         * 汇总列表的均值、总和、平方和、标准差及极值。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 要汇总的非空样本；返回结果中的极值按实部比较。
         * @param {CenteredSamples} column - 同一列的汇总与中心化结果。
         * @returns {{statisticsResult: StatisticsSummary, squareList: Array<ComplexNumber>}} 中间汇总结果：
         *   `statisticsResult` 是已格式化的单组描述性统计；`squareList` 与输入等长，第 `i` 项为
         *   `list[i]²` 的高精度值，供 `dotA2B` 复用而无需再次平方。
         */
        static _getStatisticsInfo(list, column) {
            /** @type {StatisticsSummary} */
            const statisticsResult = {};

            statisticsResult.average = Public.idealizationToString(column.average);
            statisticsResult.sum = Public.idealizationToString(column.sum);

            const list2 = StatisticsTools._changeInner(list, (x) => MathPlus.times(x, x));

            statisticsResult.sum2 = Public.idealizationToString(StatisticsTools._averageAndSum(list2).sum);

            const variance = this._populationAndSample(column.ssTot, list.length);
            statisticsResult.populationStandardDeviation = Public.idealizationToString(MathPlus.sqrt(variance[0]));
            statisticsResult.sampleStandardDeviation = Public.idealizationToString(variance[1] === 'error' ? 'error' : MathPlus.sqrt(variance[1]));

            const maxAndMin = StatisticsTools._getMaxAndMin(list);
            statisticsResult.max = Public.idealizationToString(maxAndMin.max);
            statisticsResult.min = Public.idealizationToString(maxAndMin.min);

            return {
                statisticsResult: statisticsResult,
                squareList: list2
            };
        }

        /**
         * 求解指定回归模型的参数和决定系数；失败项以 `error` 表示。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} listA - 送入回归求解器的自变量；可为原值或模型要求的变换值。
         * @param {Array<ComplexNumber|string|number>} listB - 送入最小二乘求解器的因变量；对数/指数模型中可能已变换。
         * @param {number} power - 传给多项式回归的非负整数阶数，也决定失败时生成的参数占位数。
         * @param {Array<ComplexNumber|string|number>} originalListB - 与预测函数处于同一坐标的实际因变量；
         *   可整体平移，但对数/指数模型仍需使用原始量纲计算 R²。
         * @param {function(ComplexNumber|string|number, Array<ComplexNumber|string|number>): ComplexNumber} func -
         *   模型预测函数，参数依次为原始 `x` 和已求得的系数数组；返回值用于和 `originalListB` 比较。
         * @param {ComplexNumber} ssTot - 原始因变量的离差平方和。
         * @param {number} [acc] - 最小二乘求解的工作精度。
         * @returns {{parameter: Array<ComplexNumber|'error'>, R2: ComplexNumber|'error'}} 尚未格式化的回归结果；
         *   `parameter` 含 `power + 1` 个按升幂排列的系数，求解失败时为等长 `error` 数组；`R2`
         *   使用 `originalListB` 独立计算，因而参数可求而 R² 仍可能为 `error`，反之不会发生。
         */
        static _getRegressionInfo(listA, listB, power, originalListB, func, ssTot, acc) {
            const result = {};

            try {
                result.parameter = StatisticsTools._regressionAnalysis(listA, listB, power, acc);
            } catch {
                /** 为每个回归参数生成错误占位值。 */
                result.parameter = Array.from({length: power + 1}, () => 'error');
                result.R2 = 'error';
                return result;
            }

            try {
                // 预测值与观测值必须在同一坐标中比较，平移不改变离差平方和。
                result.R2 = Public.zeroCorrect(StatisticsTools._calcR2(
                    listA,
                    originalListB,
                    // 使用已求得的参数计算预测值，并在比较模型前应用输出时的噪声校正。
                    (x) => func(x, result.parameter),
                    ssTot
                ));
            } catch {
                result.R2 = 'error';
            }

            return result;
        }

        /**
         * 导出时保留精确实数，近似系数清除底噪并舍去末尾保护位，避免将拟合尾差写入函数。
         * @private
         * @param {Array<ComplexNumber|'error'>} parameter - 尚未按显示精度舍入的回归系数。
         * @param {string} mode - 与 Public.funcToString 相同的方程类型。
         * @param {string} [asX] - 自变量或带括号的平移表达式。
         * @param {number[]} [exportAccuracies] - 各项系数导出的有效位数，顺序与 parameter 一致。
         * @returns {string} 可保存为函数的表达式或错误占位。
         */
        static _exportEquation(parameter, mode, asX, exportAccuracies) {
            if (parameter.includes('error')) {
                return 'error';
            }
            const coefficients = parameter.map(({re}, index) => {
                const targetAcc = exportAccuracies?.[index];
                const number = Public.cleanNoise(re);
                if (number.isZero() || number.noiseMag === -Infinity) {
                    return number.toString({acc: targetAcc});
                }

                // 只在原始噪声范围内寻找短小数。候选值须额外消去一段尾零，
                // 避免噪声估计偏大时一并截短普通的非整数系数。
                const guard = Public.noiseMargin(targetAcc ?? number.acc);
                const acc = targetAcc ?? number.acc - guard;
                // 样本自身也可能带有尾差（例如 1/3）。指定导出精度时只在末尾尝试收短。
                const digits = Math.max(targetAcc ? acc - guard : 1, BigNumber.getMag(number) - number.noiseMag);
                if (digits < acc && digits > guard) {
                    const rounded = new BigNumber(number, {acc: digits});
                    if (BigNumber.decimalLengthBigInt(rounded.mantissa) <= digits - guard) {
                        return rounded.toString();
                    }
                }
                return number.toString({acc});
            });
            return Public._formatFunc(coefficients, mode, asX);
        }

        /**
         * @typedef {object} RegressionCoordinates
         * @property {ComplexNumber[]} values - 拟合使用的横坐标。
         * @property {ComplexNumber|null} origin - 平移原点，未平移时为 null。
         * @property {string} variable - 方程中的自变量表达式。
         * @property {number} magnitude - 拟合横坐标的最大数量级。
         * @property {number} acc - 横坐标列的计算精度。
         */

        /**
         * 多项式和指数模型共用局部横坐标。方程中的原点必须保留全部有效位。
         * @private
         * @param {ComplexNumber[]} listA - 原始横坐标。
         * @param {CenteredSamples} columnA - 横坐标的平移结果。
         * @returns {RegressionCoordinates} 拟合和生成方程共用的横坐标信息。
         */
        static _regressionCoordinates(listA, columnA) {
            // 横坐标集中在远离零点的小区间时保留局部坐标，避免展开后再求值造成大数相消。
            const maxMagnitude = (list) => list.reduce(
                (max, value) => Math.max(max, BigNumber.getMag(value.re)), -Infinity
            );
            const offsetMag = maxMagnitude(columnA.offsets);
            const shifted = offsetMag < BigNumber.getMag(columnA.origin.re);
            return {
                values: shifted ? columnA.offsets : listA,
                origin: shifted ? columnA.origin : null,
                variable: shifted
                          ? `(${Public.formatPowerFunc([MathPlus.oppositeNumber(columnA.origin.re).toString(), '1'], '[x]')})`
                          : '[x]',
                magnitude: shifted ? offsetMag : maxMagnitude(listA),
                acc: columnA.ssTot.acc
            };
        }

        /**
         * 线性、二次模型各拟合一次。R²、显示和导出共用解出的系数，只在输出时分开处理。
         * @private
         * @param {RegressionCoordinates} coordinates - 拟合横坐标。
         * @param {CenteredSamples} columnB - 纵坐标的平移结果。
         * @param {boolean} includeExportEquation - 是否附带用于函数求值的方程。
         */
        static _getPolynomialRegressions(coordinates, columnB, includeExportEquation) {
            const acc = Math.min(coordinates.acc, columnB.ssTot.acc);
            // 拟合不超过全局上限。留不出额外保护位时，从近似系数的导出位数中扣除。
            const guardDigits = 12;
            const workAcc = Math.min(acc + guardDigits, CalcConfig.MAX_GLOBAL_CALC_ACCURACY);
            const extend = (value) => new ComplexNumber(value, {acc: workAcc});
            const originY = extend(columnB.origin);
            const y = columnB.offsets.map(extend);

            // 只移动小数点，缩放不引入额外舍入。全零偏移仍交给求解器判秩。
            const {magnitude, variable, origin} = coordinates;
            const pow = magnitude === -Infinity ? 0 : -magnitude;
            const x = coordinates.values.map((value) => new ComplexNumber(value, {
                acc: workAcc,
                pow
            }));
            const originX = origin && extend(origin);

            const linear = this._getRegressionInfo(x, y, 1, y,
                (t, [a, b]) => MathPlus.plus(a, MathPlus.times(b, t)), columnB.ssTot, workAcc
            );
            const square = this._getRegressionInfo(x, y, 2, y,
                (t, [a, b, c]) => MathPlus.plus(a, MathPlus.times(t, MathPlus.plus(b, MathPlus.times(t, c)))),
                columnB.ssTot, workAcc
            );

            for (const model of [linear, square]) {
                if (model.parameter[0] === 'error') {
                    continue;
                }
                const [a, b, c] = model.parameter.map((value) => Public.zeroCorrect(value));
                // 先撤销缩放，得到关于 x 或 x − originX 的系数。导出时保留该坐标。
                const coefficients = [MathPlus.plus(originY, a), new ComplexNumber(b, {pow})];
                if (model === square) {
                    coefficients.push(new ComplexNumber(c, {pow: 2 * pow}));
                }
                if (includeExportEquation) {
                    const exportAccuracies = coefficients.map(({re}) =>
                        re.noiseMag === -Infinity ? acc : workAcc - guardDigits
                    );
                    // 加回的原点比局部截距大至少 12 个数量级时，保护位已被平移吸收。
                    // 保留原始精度，避免把 1E215 + 1 中的个位也舍去。
                    if (BigNumber.getMag(originY.re) >= BigNumber.getMag(a.re) + guardDigits) {
                        exportAccuracies[0] = acc;
                    }
                    model.exportEquation = this._exportEquation(coefficients, 'powerFunc', variable, exportAccuracies);
                }

                // 统计页始终展示原坐标下的展开式。先合并大项，再补回局部截距。
                if (originX) {
                    let factor = coefficients[1];
                    if (model === square) {
                        const cross = MathPlus.times(coefficients[2], originX);
                        factor = MathPlus.minus(factor, cross);
                        coefficients[1] = MathPlus.minus(factor, cross);
                    }
                    coefficients[0] = MathPlus.plus(MathPlus.minus(originY, MathPlus.times(factor, originX)), a);
                }
                model.parameter = coefficients.map((value) => new ComplexNumber(value, {acc}));
            }
            return {linear, square};
        }

        /** 对数拟合还原出的系数必定非零，不能让下溢或噪声清理将模型变成零函数。 */
        static _signedExp(value, negative) {
            const magnitude = Public.cleanNoise(MathPlus.exp(value));
            if (!magnitude.re.isPositive()) {
                throw new Error('[StatisticsTools] Exponential coefficient is out of range.');
            }
            return negative ? MathPlus.minus(0, magnitude) : magnitude;
        }

        /** 用实际可导出的函数在原始样本上评分，拒绝与拟合结果不符的方程。 */
        static _scoreExponentialEquation(equation, listA, listB, ssTot, fittedR2) {
            const {rpn} = MathPlus.compile(equation);
            const negative = listB[0].re.isNegative();
            const predict = (unknown) => {
                const value = Public.cleanNoise(MathPlus.evalRPN(rpn, {unknown}));
                if (!value.onlyReal || value.isZero() || value.re.isNegative() !== negative) {
                    throw new Error('[StatisticsTools] Invalid exponential prediction.');
                }
                return value;
            };
            // 常量样本仍允许导出有效的常数函数，但没有定义 R²。
            if (ssTot.isZero()) {
                predict(listA[0]);
                return 'error';
            }
            const score = Public.zeroCorrect(this._calcR2(listA, listB, predict, ssTot));
            if (fittedR2 === 'error') {
                throw new Error('[StatisticsTools] Invalid exponential regression score.');
            }
            // 近常量样本的离差平方和很小，先扣除它放大的运算噪声，再检查系数导出时的舍入。
            const difference = Public.cleanNoise(MathPlus.minus(score, fittedR2));
            const acc = score.acc;
            const digits = Math.max(1, Math.min(acc - 8, Math.floor(acc * 0.9)));
            if (BigNumber.getMag(difference.re) > Math.max(0, BigNumber.getMag(fittedR2.re)) - digits) {
                throw new Error('[StatisticsTools] Inconsistent exponential regression score.');
            }
            return score;
        }

        /** 两种指数模型只拟合一次 ln|y| = a + b·u，保留局部截距供显示和导出。 */
        static _getExponentialRegressions(coordinates, listA, listB, lnListB, ssTot, includeExportEquation) {
            const {values, origin, variable} = coordinates;
            const negative = listB[0].re.isNegative();
            const fit = this._getRegressionInfo(values, lnListB, 1, listB,
                (u, [a, b]) => this._signedExp(MathPlus.plus(a, MathPlus.times(b, u)), negative),
                ssTot
            );
            if (fit.parameter[0] === 'error') {
                return {};
            }

            // parameter 仍是原始 x 坐标的系数，求值时不拆出可能极小或极大的 exp(a − b·x₀)。
            const [a, b] = fit.parameter.map(value => Public.cleanNoise(value));
            const local = this._signedExp(a, negative);
            const coefficient = origin ? this._signedExp(MathPlus.minus(a, MathPlus.times(b, origin)), negative) : local;
            const expEquation = this._exportEquation([local, b], 'expFunc', variable);
            const exp = {
                parameter: [coefficient, b],
                regressionEquation: Public.funcToString([local, b], 'expFunc', variable),
                R2: this._scoreExponentialEquation(expEquation, listA, listB, ssTot, fit.R2)
            };
            if (includeExportEquation) {
                exp.exportEquation = expEquation;
            }

            try {
                const base = this._signedExp(b, false);
                // 底数接近 1 时，直接保留增长率，避免底数舍入后再乘方放大误差。
                const nearUnit = BigNumber.getMag(b.re) < -Public.noiseMargin(b.acc);
                const equation = nearUnit ? expEquation : this._exportEquation([local, base], 'abxFunc', variable);
                if (!nearUnit) {
                    // 两式通过回代后共用同一评分，避免末位舍入改变等价模型的排名。
                    this._scoreExponentialEquation(equation, listA, listB, ssTot, exp.R2);
                }
                const abx = {
                    parameter: [coefficient, base],
                    regressionEquation: origin && nearUnit ? exp.regressionEquation :
                                        Public.funcToString([local, base], 'abxFunc', variable),
                    R2: exp.R2
                };
                if (includeExportEquation) {
                    abx.exportEquation = equation;
                }
                return {exp, abx};
            } catch {
                return {exp};
            }
        }

        /**
         * (内部辅助方法) 比较当前回归模型与已知的最佳模型，并根据决定系数 (R²) 确定新的最佳模型。
         * R² 值越高，表示模型的拟合优度越好。
         *
         * @private
         * @param {{bestModel:string,[model:string]:{R2:ComplexNumber|'error'}|string}} result - 正在构建的
         *   统计结果；`bestModel` 指向当前胜者，模型同名属性必须含尚未格式化的 `R2` 或 `error`。
         *   方法只读取该对象，不直接写回 `bestModel`。
         * @param {'linear'|'square'|'ln'|'exp'|'abx'|'axb'|'reciprocal'} current - 刚完成计算、准备与
         *   `result.bestModel` 比较的模型键。
         * @returns {'linear'|'square'|'ln'|'exp'|'abx'|'axb'|'reciprocal'} R² 更大的可用模型键；当前模型
         *   为 `error` 或未严格胜出时返回原 `bestModel`，相等时保持先前模型。
         */
        static _findBestModel(result, current) {
            const bestBefore = result.bestModel;
            if (result[current].R2 !== 'error') {
                if (result[bestBefore].R2 === 'error') {
                    return current;
                }
                if (MathPlus.minus(result[bestBefore].R2, result[current].R2).re.isNegative()) {
                    return current;
                }
            }
            return bestBefore;
        }

        /**
         * 计算两组数据的统计指标，并比较多种回归模型的拟合度。
         *
         * @param {Array<ComplexNumber|string|number>} listA - 自变量样本；必须非空、只含实数并与 `listB`
         *   等长。零值或负值会使部分对数/幂回归模型不可用，但不一定使全部统计失败。
         * @param {Array<ComplexNumber|string|number>} listB - 因变量样本；必须非空且只含实数，元素按索引
         *   与 `listA` 配对。样本数不足时高阶模型以 `error` 占位。
         * @param {{f?:string,g?:string,includeExportEquation?:boolean}} [options] - 样本可调用的函数及是否附带导出方程。
         * @returns {StatisticsAnalysisResult} 完整统计结果。所有直接数值字段均已转换为显示字符串；
         *   模型不满足定义域、样本不足或设计矩阵不满列秩时，不删除模型字段，而是在对应
         *   `parameter`、`regressionEquation`、`R2` 中保留 `error`，便于 UI 使用固定结构渲染。
         * @throws {Error} 数据长度不一致、包含复数或不足以拟合时抛出。
         */
        static statisticsCalc(listA, listB, {f, g, includeExportEquation = false} = {}) {
            if (listA.length !== listB.length) {
                throw new Error('[StatisticsTools] Data mismatch.');
            }
            if (listA.length === 0) {
                throw new Error('[StatisticsTools] Input data cannot be empty.');
            }

            // 不污染传入的原始数组
            listA = [...listA];
            listB = [...listB];

            const functions = {f, g};
            // 最高精度的统计样本直接按当前舍入噪声判零，避免整式或子表达式翻倍重算。
            const verifySamples = CalcConfig.globalCalcAccuracy < CalcConfig.MAX_GLOBAL_CALC_ACCURACY;
            for (let i = 0; i < listA.length; i++) {
                if (typeof listA[i] === 'string') {
                    listA[i] = MathPlus._analysisInput(MathPlus.compile(listA[i]).rpn, functions, verifySamples);
                }
                if (typeof listB[i] === 'string') {
                    listB[i] = MathPlus._analysisInput(MathPlus.compile(listB[i]).rpn, functions, verifySamples);
                }
            }
            for (let i = 0; i < listA.length; i++) {
                // 统计量和各模型的定义域共用同一份逐分量去噪后的样本。
                listA[i] = Public.cleanNoise(new ComplexNumber(listA[i]));
                listB[i] = Public.cleanNoise(new ComplexNumber(listB[i]));

                if (!listA[i].onlyReal) {
                    throw new Error('[StatisticsTools] Complex number appear in the inputA.');
                }
                if (!listB[i].onlyReal) {
                    throw new Error('[StatisticsTools] Complex number appear in the inputB.');
                }
            }

            const result = {};
            result.n = listA.length.toString();
            const statesA = this._getListInfo(listA);
            const statesB = this._getListInfo(listB);
            const columnA = this._centerSamples(listA, statesA);
            const columnB = this._centerSamples(listB, statesB);
            const statisticsInfoA = this._getStatisticsInfo(listA, columnA);
            const statisticsInfoB = this._getStatisticsInfo(listB, columnB);
            for (const key in statisticsInfoA.statisticsResult) {
                result[key + 'A'] = statisticsInfoA.statisticsResult[key];
                result[key + 'B'] = statisticsInfoB.statisticsResult[key];
            }
            const sumAB = this._dotProduct(columnA.deviations, columnB.deviations);
            const covariance = this._populationAndSample(sumAB, listA.length);
            const correlationCoefficient = this._correlationCoefficient(sumAB, columnA.ssTot, columnB.ssTot);

            result.dotAB = Public.idealizationToString(this._dotProduct(listA, listB));
            result.dotA2B = Public.idealizationToString(this._dotProduct(statisticsInfoA.squareList, listB));
            result.totalCovariance = Public.idealizationToString(covariance[0]);
            result.sampleCovariance = Public.idealizationToString(covariance[1]);
            result.r = Public.idealizationToString(correlationCoefficient);

            result.bestModel = 'linear';
            const absListB = this._getAbsList(listB);
            let lnListA;
            if (!statesA.zero && !statesA.negative) {
                lnListA = this._changeInner(listA, (x) => MathPlus.ln(x));
            }
            let lnListB;
            if (!statesB.zero && !(statesB.positive && statesB.negative)) {
                lnListB = this._changeInner(absListB, (x) => MathPlus.ln(x));
            }
            const errorWith2parameter = {
                parameter: ['error', 'error'],
                regressionEquation: 'error',
                R2: 'error'
            };
            if (includeExportEquation) {
                errorWith2parameter.exportEquation = 'error';
            }

            if ((!statesA.positive && !statesA.negative && statesA.zero) || listA.length === 1) {
                for (const key of ['linear', 'ln', 'axb', 'exp', 'abx', 'reciprocal', 'square']) {
                    result[key] = structuredClone(errorWith2parameter);
                    result[key].model = key;
                }
                result.square.parameter.push('error');
                return result;
            }

            const ssTotB = columnB.ssTot;

            const coordinates = this._regressionCoordinates(listA, columnA);
            Object.assign(result, this._getPolynomialRegressions(coordinates, columnB, includeExportEquation));
            result.bestModel = this._findBestModel(result, 'square');

            // 对数模型 y=a+b·ln(x) 要求所有 x>0。
            if (statesA.negative || statesA.zero) {
                result.ln = structuredClone(errorWith2parameter);
            } else {
                result.ln = this._getRegressionInfo(lnListA, listB, 1, listB,
                    (x, coefficient) => MathPlus.plus(MathPlus.times(coefficient[1], x), coefficient[0]),
                    ssTotB
                );
            }
            result.bestModel = this._findBestModel(result, 'ln');

            // 幂模型 y=a·x^b 线性化为 ln|y|=ln|a|+b·ln(x)，要求 x>0 且 y 非零同号。
            if (statesA.negative || statesA.zero || statesB.zero || (statesB.positive && statesB.negative)) {
                result.axb = structuredClone(errorWith2parameter);
            } else {
                result.axb = this._getRegressionInfo(lnListA, lnListB, 1, listB,
                    (x, coefficient) => {
                        const mid = MathPlus.exp(MathPlus.plus(MathPlus.times(coefficient[1], x), coefficient[0]));
                        return statesB.negative ? MathPlus.minus(0, mid) : mid;
                    },
                    ssTotB
                );
                try {
                    const p0 = result.axb.parameter[0];
                    if (p0 !== 'error') {
                        result.axb.parameter[0] = this._signedExp(p0, statesB.negative);
                    }
                } catch {
                    result.axb = structuredClone(errorWith2parameter);
                }
            }
            result.bestModel = this._findBestModel(result, 'axb');

            let exponential;
            if (lnListB) {
                try {
                    exponential = this._getExponentialRegressions(
                        coordinates, listA, listB, lnListB, ssTotB, includeExportEquation
                    );
                } catch {
                    exponential = null;
                }
            }
            result.exp = exponential?.exp ?? structuredClone(errorWith2parameter);
            result.abx = exponential?.abx ?? structuredClone(errorWith2parameter);
            result.bestModel = this._findBestModel(result, 'exp');
            result.bestModel = this._findBestModel(result, 'abx');

            // 倒数模型 y=a+b/x 通过把自变量替换为 1/x 转成线性回归，故 x 不能为零。
            if (statesA.zero) {
                result.reciprocal = structuredClone(errorWith2parameter);
            } else {
                const reciprocalListA = this._changeInner(listA, (x) => MathPlus.divide(1, x));
                result.reciprocal = this._getRegressionInfo(reciprocalListA, listB, 1, listB,
                    (x, coefficient) => MathPlus.plus(MathPlus.times(coefficient[1], x), coefficient[0]),
                    ssTotB
                );
            }
            result.bestModel = this._findBestModel(result, 'reciprocal');

            for (let key in result) {
                if (Public.typeOf(result[key]) === 'object') {
                    const mode = ['linear', 'square'].includes(key) ? 'powerFunc' : `${key}Func`;
                    result[key].regressionEquation ??= Public.funcToString(result[key].parameter, mode);
                    if (includeExportEquation) {
                        result[key].exportEquation ??= this._exportEquation(result[key].parameter, mode);
                    }
                    result[key].R2 = Public.idealizationToString(result[key].R2);
                    result[key].parameter = Public.idealizationToString(result[key].parameter);
                    result[key].model = key;
                }
            }
            return result;
        }
    }

    /**
     * 求根校验失败时，候选根数组附带 `reliable = false`；通过时省略该属性。
     * @template T
     * @typedef {Array<T> & {reliable?: boolean}} CheckedRoots
     */

    /**
     * 多项式区间与特征点分析结果。
     *
     * @typedef {object} PowerFunctionAnalysisResult
     * @property {string} equation - 按降幂规范化的多项式表达式。
     * @property {[string, string]} range - 值域左右边界；无穷使用 `-inf`/`+inf`。
     * @property {Array<[string, string]>} increasingInterval - 单调递增区间；
     *   不存在时为 `[['null','null']]`，无穷端点使用专用字符串。
     * @property {Array<[string, string]>} decreasingInterval - 与上项采用相同编码的单调递减区间。
     * @property {Array<[string, string]>} maximumPoint - 极大值点 `[x,y]` 列表；不存在时使用空点哨兵。
     * @property {Array<[string, string]>} minimumPoint - 极小值点 `[x,y]` 列表；不存在时使用空点哨兵。
     * @property {Array<[string, string]>} convexInterval - 凸区间列表；端点编码与单调区间一致。
     * @property {Array<[string, string]>} concaveInterval - 凹区间列表；端点编码与单调区间一致。
     * @property {Array<[string, string]>} inflectionPoint - 拐点 `[x,y]` 列表；不存在时使用空点哨兵。
     * @property {Array<string>} roots - 已格式化实根/复根列表；无根为 `['null']`，
     *   恒等于零为 `['anyRealNumber']`，升精后仍无法验证根时为 `['error']`。
     */

    /**
     * 分析最高四次的实系数多项式。
     *
     * @class PowerFunctionTools
     */
    class PowerFunctionTools {
        /**
         * 阻止实例化静态工具类。
         *
         * @throws {Error} 始终抛出。
         */
        constructor() {
            throw new Error('[PowerFunctionTools] PowerFunctionTools is a static class and should not be instantiated.');
        }

        /**
         * 对一个包含数值（或可转换为数值的对象）的数组进行原地升序排序。
         * 注意：此排序主要基于数值的实部进行比较。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 按元素实部升序排列的数组；此方法直接调用
         *   `Array#sort` 修改并返回同一个数组引用，复数虚部不参与次序比较。
         * @returns {Array<ComplexNumber|string|number>} 与 `list` 相同的数组引用；元素已按实部从小到大
         *   重排，实部相等的项由 JavaScript 稳定排序保留原相对次序。
         */
        static _sort(list) {
            list.sort((a, b) => {
                const diff = MathPlus.minus(a, b).re.mantissa;
                if (diff > 0n) {
                    return 1;
                }
                if (diff < 0n) {
                    return -1;
                }
                return 0;
            });
            return list;
        }

        /**
         * 使用霍纳法计算多项式在 x 处的值。
         *
         * @private
         * @param {Array<string|number|bigint|BigNumber|ComplexNumber|Array>} list - 非空、按最高次项到常数项
         *   排列的系数；允许零系数且不要求先去除前导零，方法不会改变该数组。
         * @param {string|number|bigint|BigNumber|ComplexNumber} x - 代入多项式的实数或复数自变量；
         *   霍纳迭代沿用其高精度表示，避免显式构造各次幂。
         * @returns {ComplexNumber} 多项式值。
         */
        static _getPowerFunctionValue(list, x) {
            // 霍纳法把 a_nx^n+...+a_0 改写为 (...(a_nx+a_(n-1))x+...)x+a_0。
            let result = new ComplexNumber(list[0]);
            const input = new ComplexNumber(x);

            for (let i = 1; i < list.length; i++) {
                result = MathPlus.plus(
                    MathPlus.times(result, input),
                    list[i]
                );
            }
            return result;
        }

        /**
         * 按幂法则计算多项式导数。
         *
         * @private
         * @param {Array<string|number|bigint|BigNumber|ComplexNumber|Array>} list - 按降幂排列的 `n + 1`
         *   个系数；常数多项式返回空导数系数数组，原数组不会被修改。
         * @returns {Array<ComplexNumber>} 仍按降幂排列的导数系数；若输入表示 n 次多项式，返回 n 项，
         *   第 `i` 项为原系数乘以对应幂次。常数项被移除。
         */
        static _differentiate(list) {
            const result = [];
            const len = list.length;
            for (let i = 0; i < len - 1; i++) {
                result.push(MathPlus.times(list[i], new BigNumber(len - i - 1, {acc: list[i].acc})));
            }
            return result;
        }

        /**
         * 求解一次方程 ax + b = 0。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 严格按 `[a, b]` 传入 `ax + b = 0` 的系数；
         *   调用方应先消除前导零，`a = 0` 不属于一次方程。
         * @returns {[ComplexNumber]} 仅含 `-b/a` 的单元素数组；使用数组是为了与二、三、四次求根器保持统一调用协议。
         */
        static _solveLinear(list) {
            const a = list[0], b = list[1];

            const root = MathPlus.divide(MathPlus.minus(0, b), a);
            return [root];
        }

        /**
         * 使用求根公式求解二次方程。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 严格按降幂 `[a, b, c]` 传入的系数；
         *   `a` 应非零。返回根会去除精度噪声，共轭复根的标记约定供上层分析使用。
         * @returns {Array<ComplexNumber|null>} 判别式为零时返回一个去重实根；大于零时返回两个按实部升序的实根；
         *    小于零时返回两个共轭复根并在末尾附加 `null`，供只分析实轴的上层识别。
         */
        static _solveQuadratic(list) {
            const
                a = list[0],
                b = list[1],
                c = list[2];

            const b2 = MathPlus.times(b, b);
            const fourAC = MathPlus.times(MathPlus.times(a, c), 4);
            const delta = Public.zeroCorrect(MathPlus.minus(b2, fourAC), b2, fourAC).re;
            // Δ=b²-4ac 的符号分别对应重实根、两个实根或一对共轭复根。
            const deltaSign = delta.mantissa;

            const mid1 = MathPlus.divide(
                b,
                MathPlus.times(-2, a)
            );
            const mid2 = MathPlus.divide(
                MathPlus.sqrt(delta),
                MathPlus.times(2, a)
            );

            if (deltaSign === 0n) {
                return [mid1];
            }

            if (deltaSign > 0n) {
                // 先同号相加得到绝对值较大的根，再按根的乘积 c/a 求另一个根。
                const largeRoot = mid1.re.isNegative() === mid2.re.isNegative()
                                  ? MathPlus.plus(mid1, mid2)
                                  : MathPlus.minus(mid1, mid2);
                const smallRoot = MathPlus.divide(c, MathPlus.times(a, largeRoot));
                return PowerFunctionTools._sort([largeRoot, smallRoot]);
            }

            // 末尾的 null 标记一对共轭复根。
            return [
                MathPlus.plus(mid1, mid2),
                MathPlus.minus(mid1, mid2),
                null
            ];
        }

        /**
         * 按可能的重数重构多项式，检查整组根是否与全部系数一致。
         * 解析公式会合并重根；最高四次时只需枚举少量正整数重数分配。
         * @private
         * @param {Array<ComplexNumber>} coeffs - 按降幂排列的工作精度系数。
         * @param {Array<ComplexNumber>} roots - 已清理噪声且不含 null 哨兵的候选根。
         * @param {number} requiredDigits - 系数校验要求的有效数字位数。
         * @returns {boolean} 是否存在总重数等于次数且重构系数通过检查的分配。
         */
        static _checkRootSet(coeffs, roots, requiredDigits) {
            const degree = coeffs.length - 1;
            if (roots.length === 0 || roots.length > degree) {
                return false;
            }

            const zero = new ComplexNumber(0, {acc: coeffs[0].acc});
            const magnitudes = roots.map((root) => MathPlus.abs(root));

            const multiplyFactor = (values, root, add) => [
                values[0],
                ...values.map((value, i) => {
                    const product = MathPlus.times(value, root);
                    return add ? MathPlus.plus(values[i + 1] ?? zero, product)
                               : MathPlus.minus(values[i + 1] ?? zero, product);
                })
            ];

            const check = (index, remaining, rebuilt, scales) => {
                if (index === roots.length) {
                    return remaining === 0 && coeffs.every((value, i) => {
                        const error = MathPlus.abs(MathPlus.minus(rebuilt[i], value)).re;
                        // 绝对值卷积给出各系数的尺度，零系数也允许重构中的舍入误差。
                        const scaleMag = Math.max(BigNumber.getMag(scales[i].re), BigNumber.getMag(MathPlus.abs(value).re));
                        return error.isZero() || BigNumber.getMag(error) <= scaleMag - requiredDigits;
                    });
                }

                const maxMultiplicity = remaining - (roots.length - index - 1);
                for (let multiplicity = 1; multiplicity <= maxMultiplicity; multiplicity++) {
                    rebuilt = multiplyFactor(rebuilt, roots[index], false);
                    scales = multiplyFactor(scales, magnitudes[index], true);
                    if (check(index + 1, remaining - multiplicity, rebuilt, scales)) {
                        return true;
                    }
                }
                return false;
            };

            return check(0, degree, [coeffs[0]], [MathPlus.abs(coeffs[0])]);
        }

        /** 按输出规则清理候选根，再分别验证逐根残差和包含重数的整组系数。 */
        static _checkRoots(coeffs, roots, requiredDigits) {
            const candidates = roots.filter(root => root !== null).map(root => Public.zeroCorrect(root));
            return candidates.length > 0 && candidates.every(candidate => {
                const residual = MathPlus.abs(PowerFunctionTools._getPowerFunctionValue(coeffs, candidate)).re;
                if (residual.isZero()) {
                    return true;
                }

                // 用 Σ|aᵢ||x|ⁱ 归一化残差，兼容大根、复根及系数整体缩放。
                const magnitude = MathPlus.abs(candidate);
                const scale = PowerFunctionTools._getPowerFunctionValue(coeffs.map(value => MathPlus.abs(value)), magnitude).re;
                return BigNumber.getMag(residual) <= BigNumber.getMag(scale) - requiredDigits;
            }) && PowerFunctionTools._checkRootSet(coeffs, candidates, requiredDigits);
        }

        /**
         * 回代并重构系数检查解析根；相消导致精度不足时提高工作精度重算。
         * 初始精度为 36 位时直接升至上限，其他精度逐轮倍增。只调整工作精度，不修改全局配置。
         * 达到上限仍未通过校验时警告一次，标记为不可靠的候选根只供诊断。
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 按降幂排列的系数。
         * @param {function(Array<ComplexNumber>): Array<ComplexNumber|null>} solve - 沿用系数精度的解析求根器。
         * @param {function(number): Array<BigNumber|ComplexNumber>} [recompute] - 按工作精度重新求值原系数或导数系数。
         * @returns {CheckedRoots<ComplexNumber|null>} 舍入回输入精度的候选根。
         */
        static _solveWithPrecisionCheck(list, solve, recompute) {
            const coeffs = list.map((value) => new ComplexNumber(value));
            const acc = Math.min(...coeffs.map((value) => value.acc));
            const maxAcc = CalcConfig.MAX_GLOBAL_CALC_ACCURACY;
            const requiredDigits = Math.max(1, Math.min(acc - 8, Math.floor(acc * 0.9)));
            let workAcc = acc;

            while (true) {
                const values = recompute && workAcc > acc ? recompute(workAcc) : coeffs;
                const workCoeffs = values.map(value => new ComplexNumber(value, {acc: workAcc}));
                let roots = workCoeffs[0].isZero() ? [] : solve(workCoeffs);
                let reliable = PowerFunctionTools._checkRoots(workCoeffs, roots, requiredDigits);
                const atLimit = workAcc >= maxAcc;

                // 解析式相消可能损失小根的有效位。仅对完整的单根组做一次牛顿校正，仍须通过原校验。
                if (!reliable && atLimit && roots.filter(root => root !== null).length === list.length - 1) {
                    const derivative = PowerFunctionTools._differentiate(workCoeffs);
                    const refined = roots.map(root => {
                        if (root === null) {
                            return null;
                        }
                        const slope = Public.cleanNoise(PowerFunctionTools._getPowerFunctionValue(derivative, root));
                        if (slope.isZero()) {
                            return root;
                        }
                        const residual = PowerFunctionTools._getPowerFunctionValue(workCoeffs, root);
                        return MathPlus.minus(root, MathPlus.divide(residual, slope));
                    });
                    if (PowerFunctionTools._checkRoots(workCoeffs, refined, requiredDigits)) {
                        roots = refined;
                        reliable = true;
                    }
                }

                if (reliable || atLimit) {
                    /** @type {CheckedRoots<ComplexNumber|null>} */
                    const result = roots.map(root => root === null ? null : new ComplexNumber(root, {acc}));
                    if (!reliable) {
                        result.reliable = false;
                        console.warn(`[PowerFunctionTools] Maximum working precision (${workAcc} digits) reached, but the residual or root set coefficient check still fails. Due to insufficient precision, the computed roots may be unreliable.`);
                    }

                    return result;
                }
                workAcc = acc === 36 ? maxAcc : Math.min(maxAcc, workAcc * 2);
            }
        }

        /**
         * 使用盛金公式求解三次方程。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 严格按降幂 `[a, b, c, d]` 传入的系数；
         *   首项 `a` 应非零。重根会按内部近零判定合并，输入数组不被改写。
         * @param {function(number): Array<BigNumber|ComplexNumber>} [recompute] - 升精时重算系数。
         * @returns {CheckedRoots<ComplexNumber|null>} 按精度判定去重后的根：三个互异实根按实部排序；
         *   一个单根与一个二重根时按 `[单根, 二重根]` 返回；一实根加一对共轭复根时返回三个根
         *   并追加 `null` 哨兵。上层只取次数范围内的真实根项。
         */
        static _solveCubic(list, recompute) {
            return PowerFunctionTools._solveWithPrecisionCheck(list, PowerFunctionTools._solveCubicFormula, recompute);
        }

        /**
         * 沿用系数实例的工作精度执行解析公式，分支和返回约定同 _solveCubic。
         * @private
         */
        static _solveCubicFormula(list) {
            // 公式常量显式采用系数精度，避免裸数字按全局默认精度截断中间结果。
            const [
                zero, one, negativeOne, two, negativeTwo, three, negativeThree,
                four, six, nine, oneAndHalf
            ] = [0, 1, -1, 2, -2, 3, -3, 4, 6, 9, '1.5'].map((value) => new BigNumber(value, {acc: list[0].acc}));

            const
                a = list[0],
                b = list[1],
                c = list[2],
                d = list[3];

            const b2 = MathPlus.times(b, b);
            const threeAC = MathPlus.times(MathPlus.times(a, c), three);
            const A = Public.zeroCorrect(MathPlus.minus(b2, threeAC), b2, threeAC).re;

            const bc = MathPlus.times(b, c);
            const nineAD = MathPlus.times(MathPlus.times(a, d), nine);
            const B = Public.zeroCorrect(MathPlus.minus(bc, nineAD), bc, nineAD).re;

            const c2 = MathPlus.times(c, c);
            const threeBD = MathPlus.times(MathPlus.times(b, d), three);
            const C = Public.zeroCorrect(MathPlus.minus(c2, threeBD), c2, threeBD).re;

            const B2 = MathPlus.times(B, B);
            const fourAC = MathPlus.times(MathPlus.times(A, C), four);
            const delta = Public.zeroCorrect(MathPlus.minus(B2, fourAC), B2, fourAC).re;

            // 盛金公式以 A=b²-3ac、B=bc-9ad、C=c²-3bd 和 Δ=B²-4AC 分类根的性质。
            if (A.isZero() && B.isZero()) {
                return [MathPlus.divide(
                    b,
                    MathPlus.times(a, negativeThree)
                )];
            }

            if (delta.isPositive()) {
                // Δ>0：一个实根与一对共轭复根。
                const mid1 = MathPlus.times(a, oneAndHalf);
                const mid2 = MathPlus.minus(
                    MathPlus.times(A, b),
                    MathPlus.times(mid1, B)
                );
                const mid3 = MathPlus.times(mid1, MathPlus.sqrt(delta));
                const w1 = MathPlus.cbrt(MathPlus.plus(mid2, mid3));
                const w2 = MathPlus.cbrt(MathPlus.minus(mid2, mid3));

                const re = MathPlus.divide(
                    MathPlus.minus(MathPlus.divide(MathPlus.plus(w1, w2), two), b),
                    MathPlus.times(a, three)
                ).re;
                const im = MathPlus.divide(
                    MathPlus.times(MathPlus.minus(w1, w2), MathPlus.sqrt(three)),
                    MathPlus.times(a, six)
                ).re;

                return [
                    MathPlus.divide(
                        MathPlus.minus(zero, MathPlus.plus(MathPlus.plus(w1, w2), b)),
                        MathPlus.times(a, three)
                    ),
                    new ComplexNumber([re, im]),
                    new ComplexNumber([re, MathPlus.minus(zero, im).re]),
                    null
                ];
            }

            if (delta.isZero()) {
                // Δ=0 且 A、B 不同时为零：root1 为单根、root2 为二重根；上层依赖单根位于索引 0。
                const k = MathPlus.divide(B, A);
                const root1 = MathPlus.minus(k, MathPlus.divide(b, a));
                const root2 = MathPlus.divide(k, negativeTwo);

                return [root1, root2];
            }

            const absA = MathPlus.abs(A);
            // Δ<0 为不可约情形，使用三角形式得到三个互异实根。
            const T = MathPlus.divide(
                MathPlus.minus(
                    MathPlus.times(MathPlus.times(absA, b), two),
                    MathPlus.times(MathPlus.times(a, B), three)
                ),
                MathPlus.times(MathPlus.pow(absA, oneAndHalf), two)
            );
            let ct;
            // 将 T 钳制到 arccos 的定义域，吸收有限精度运算的边界残差。
            if (!MathPlus.plus(MathPlus.abs(T), negativeOne).re.isPositive()) {
                ct = MathPlus.divide(MathPlus.arccos(T), three);
            } else {
                ct = MathPlus.divide(MathPlus.arccos(T.re.isPositive() ? one : negativeOne), three);
            }
            const cosCT = MathPlus.cos(ct);
            const sinCT = MathPlus.sin(ct);
            const mid1 = MathPlus.divide(
                MathPlus.minus(
                    MathPlus.times(MathPlus.sqrt(absA), cosCT),
                    b
                ),
                MathPlus.times(a, three)
            );
            const mid2 = MathPlus.divide(
                MathPlus.times(
                    MathPlus.sqrt(MathPlus.times(absA, three)),
                    sinCT
                ),
                MathPlus.times(a, three)
            );
            const root1 = MathPlus.plus(mid1, mid2);
            const root2 = MathPlus.minus(mid1, mid2);
            const root3 = MathPlus.divide(
                MathPlus.plus(
                    b,
                    MathPlus.times(cosCT, MathPlus.times(two, MathPlus.sqrt(absA)))
                ),
                MathPlus.times(a, negativeThree)
            );
            return PowerFunctionTools._sort([root1, root2, root3]);
        }

        /**
         * 使用天珩公式解析求解四次方程 ax⁴ + bx³ + cx² + dx + e = 0。
         * 按判别式区分重根、实根和共轭复根组合，部分分支通过预解三次方程构造根。
         *
         * @private
         * @param {Array<ComplexNumber|string|number>} list - 严格按降幂 `[a, b, c, d, e]` 传入的四次
         *   方程系数；`a` 必须非零，每项均需可转换为 `ComplexNumber`。方法返回解析根但不修改系数数组。
         * @param {function(number): Array<BigNumber>} [recompute] - 升精时重算系数。
         * @returns {CheckedRoots<ComplexNumber>} 解析根数组；重根会合并去重（存在重根时返回少于 4 个根，
         *   无重根时返回 4 个根）；元素顺序来自天珩公式的符号组合，不承诺按实部或虚部排序。
         */
        static _solveQuartic(list, recompute) {
            return PowerFunctionTools._solveWithPrecisionCheck(list, PowerFunctionTools._solveQuarticFormula, recompute);
        }

        /**
         * 沿用系数实例的工作精度执行解析公式，分支和返回约定同 _solveQuartic。
         * @private
         */
        static _solveQuarticFormula(list) {
            // 公式常量显式采用系数精度，避免裸数字按全局默认精度截断中间结果。
            const [
                zero, one, negativeOne, two, negativeTwo, three, four, negativeFour,
                eight, nine, sixteen, sixtyFour, oneAndHalf
            ] = [0, 1, -1, 2, -2, 3, 4, -4, 8, 9, 16, 64, '1.5'].map((value) => new BigNumber(value, {acc: list[0].acc}));

            // 仅对舍入后为负的被开方数执行判零，保留接近零的正值。
            const correctNonnegative = (value, ...refs) =>
                value.re.isNegative() ? Public.zeroCorrect(value, ...refs) : value;

            const
                a = list[0],
                b = list[1],
                c = list[2],
                d = list[3],
                e = list[4];

            // 判别式的平方沿用四则运算的精确分数，避免通用幂运算先舍入循环小数。
            const a2 = MathPlus.times(a, a);
            const b2 = MathPlus.times(b, b);
            const ac = MathPlus.times(a, c);
            const termD1 = MathPlus.times(b2, three);
            const termD2 = MathPlus.times(ac, eight);
            const D = Public.zeroCorrect(MathPlus.minus(termD1, termD2), termD1, termD2).re;

            const termE1 = MathPlus.times(MathPlus.times(MathPlus.times(a, b), c), four);
            const termE2 = MathPlus.times(MathPlus.times(a2, d), eight);
            const termE12 = MathPlus.minus(termE1, termE2);
            const termE3 = MathPlus.times(b2, b);
            const E = Public.zeroCorrect(MathPlus.minus(termE12, termE3), termE1, termE2, termE3).re;

            const f1 = MathPlus.plus(
                MathPlus.times(MathPlus.times(b2, b2), three),
                MathPlus.times(MathPlus.times(ac, ac), sixteen)
            );
            const f2 = MathPlus.times(MathPlus.minus(
                MathPlus.times(a2, MathPlus.times(b, d)),
                MathPlus.times(b2, ac)
            ), sixteen);
            const termF12 = MathPlus.plus(f1, f2);
            const termF3 = MathPlus.times(
                MathPlus.times(a2, MathPlus.times(a, e)),
                sixtyFour
            );
            const F = Public.zeroCorrect(MathPlus.minus(termF12, termF3), f1, f2, termF3).re;

            const termA1 = MathPlus.times(D, D);
            const termA2 = MathPlus.times(three, F);
            const A = Public.zeroCorrect(MathPlus.minus(termA1, termA2), termA1, termA2).re;

            const termB1 = MathPlus.times(D, F);
            const termB2 = MathPlus.times(MathPlus.times(E, E), nine);
            const B = Public.zeroCorrect(MathPlus.minus(termB1, termB2), termB1, termB2).re;

            const termC1 = MathPlus.times(F, F);
            const termC2 = MathPlus.times(MathPlus.times(D, MathPlus.times(E, E)), three);
            const C = Public.zeroCorrect(MathPlus.minus(termC1, termC2), termC1, termC2).re;

            const termDelta1 = MathPlus.times(B, B);
            const termDelta2 = MathPlus.times(MathPlus.times(A, C), four);
            const delta = Public.zeroCorrect(MathPlus.minus(termDelta1, termDelta2), termDelta1, termDelta2).re;

            // 判别量落入噪声范围时，重根和相近单根均可能通过回代。交给外层升精，不能直接合并。
            const uncertainZero = (value, ...terms) => value.isZero() &&
                terms.some(term => term.noiseMag !== -Infinity && !term[BigNumber._ratio]);
            if (a.acc < CalcConfig.MAX_GLOBAL_CALC_ACCURACY && (
                uncertainZero(D, termD1.re, termD2.re) ||
                uncertainZero(E, termE1.re, termE2.re, termE3.re) ||
                uncertainZero(F, f1.re, f2.re, termF3.re) ||
                uncertainZero(delta, D, E, F, A, B, C)
            )) {
                return [];
            }

            // 天珩公式以 D、E、F 及其导出判别式 A、B、C、Δ 区分重根和实/复根组合。
            if (D.isZero() && E.isZero() && F.isZero()) {
                // D=E=F=0：四重实根。
                return [MathPlus.divide(b, MathPlus.times(a, negativeFour))];
            }

            if (!D.isZero() && !E.isZero() && !F.isZero() &&
                [A, B, C].every(value => Public.cleanNoise(value).isZero())) {
                // A、B、C 仅在噪声范围内一致判零时先升精。到达上限后仍须回代并按重数重构系数。
                if (a.acc < CalcConfig.MAX_GLOBAL_CALC_ACCURACY && !(A.isZero() && B.isZero() && C.isZero())) {
                    return [];
                }
                // D、E、F 非零且 A=B=C=0：一个单实根和一个三重实根。
                const mid0 = MathPlus.times(MathPlus.times(a, D), negativeFour);
                const mid1 = MathPlus.divide(
                    MathPlus.times(b, D),
                    mid0
                );
                return [
                    MathPlus.minus(
                        mid1,
                        MathPlus.divide(MathPlus.times(E, nine), mid0)
                    ),
                    MathPlus.plus(
                        mid1,
                        MathPlus.divide(MathPlus.times(E, three), mid0)
                    )
                ];
            }

            if (!D.isZero() && E.isZero() && F.isZero()) {
                // E=F=0、D≠0：两对二重根，D 的符号决定实根或复根。
                const mid0 = MathPlus.times(a, negativeFour);
                const mid1 = MathPlus.divide(b, mid0);
                const mid2 = MathPlus.divide(MathPlus.sqrt(D), mid0);
                return [
                    MathPlus.plus(mid1, mid2),
                    MathPlus.minus(mid1, mid2)
                ];
            }

            if (
                !A.isZero() && !B.isZero() && !C.isZero() &&
                delta.isZero()
            ) {
                // A、B、C 非零且 Δ=0：一对二重实根，另两根由 A、B 的符号决定。
                const mid0 = MathPlus.divide(
                    b,
                    MathPlus.times(a, negativeFour)
                );
                const mid1 = MathPlus.divide(
                    MathPlus.divide(MathPlus.times(MathPlus.times(A, E), two), B),
                    MathPlus.times(a, negativeFour)
                );
                const root1 = MathPlus.plus(mid0, mid1);
                const mid2 = MathPlus.minus(mid0, mid1);
                const mid3 = MathPlus.divide(
                    MathPlus.sqrt(MathPlus.divide(
                        MathPlus.times(B, two),
                        A
                    )),
                    MathPlus.times(a, negativeFour)
                );
                return [root1, MathPlus.plus(mid2, mid3), MathPlus.minus(mid2, mid3)];
            }

            if (delta.isPositive()) {
                // Δ>0：两个互异实根和一对共轭复根。
                const mid1 = MathPlus.minus(
                    MathPlus.times(A, D),
                    MathPlus.times(B, oneAndHalf)
                );
                const mid2 = MathPlus.times(oneAndHalf, MathPlus.sqrt(delta));
                const z1 = MathPlus.cbrt(MathPlus.plus(mid1, mid2));
                const z2 = MathPlus.cbrt(MathPlus.minus(mid1, mid2));
                const midZ = MathPlus.plus(z1, z2);
                const termZ1 = MathPlus.times(D, D);
                const termZ2 = MathPlus.times(A, three);
                const termZ3 = MathPlus.times(midZ, midZ);
                const termZ4 = MathPlus.times(D, midZ);
                const z = MathPlus.sqrt(correctNonnegative(
                    MathPlus.plus(MathPlus.minus(termZ1, termZ2), MathPlus.minus(termZ3, termZ4)),
                    termZ1, termZ2, termZ3, termZ4
                ));
                const mid4 = MathPlus.divide(b, MathPlus.times(a, negativeFour));
                const mid5 = MathPlus.divide(
                    MathPlus.times(
                        MathPlus.sgn(E),
                        MathPlus.sqrt(MathPlus.divide(
                            correctNonnegative(MathPlus.plus(D, midZ), D, midZ),
                            three
                        ))
                    ),
                    MathPlus.times(a, four)
                );
                const termReal = MathPlus.times(MathPlus.plus(z, D), two);
                const mid6 = MathPlus.divide(
                    MathPlus.sqrt(MathPlus.divide(
                        correctNonnegative(MathPlus.minus(termReal, midZ), termReal, midZ),
                        three
                    )),
                    MathPlus.times(a, four)
                );
                const root1 = MathPlus.plus(MathPlus.plus(mid4, mid5), mid6);
                const root2 = MathPlus.minus(MathPlus.plus(mid4, mid5), mid6);
                const termImaginary = MathPlus.times(MathPlus.minus(z, D), two);
                const im = MathPlus.divide(
                    MathPlus.sqrt(MathPlus.divide(
                        correctNonnegative(MathPlus.plus(termImaginary, midZ), termImaginary, midZ),
                        three
                    )),
                    MathPlus.times(a, four)
                ).re;
                const re = MathPlus.minus(mid4, mid5).re;
                const root3 = new ComplexNumber([re, im]);
                const root4 = new ComplexNumber([re, MathPlus.minus(zero, im).re]);
                return [root1, root2, root3, root4];
            }

            if (E.isZero() && F.isPositive() && !D.isZero()) {
                // E=0、F>0：按 D 与 F 的组合直接构造四个根。
                const mid0 = MathPlus.times(MathPlus.sqrt(F), two);
                const mid1 = MathPlus.sqrt(MathPlus.plus(D, mid0));
                const radicand = MathPlus.minus(D, mid0);
                // D>0 时两项均应非负，D<0 时保留复根所需的负值。
                const mid2 = MathPlus.sqrt(D.isPositive() ? correctNonnegative(radicand, D, mid0) : radicand);
                const mid3 = MathPlus.times(a, negativeFour);
                const root1 = MathPlus.divide(
                    MathPlus.minus(b, mid1),
                    mid3
                );
                const root2 = MathPlus.divide(
                    MathPlus.plus(b, mid1),
                    mid3
                );
                const root3 = MathPlus.divide(
                    MathPlus.minus(b, mid2),
                    mid3
                );
                const root4 = MathPlus.divide(
                    MathPlus.plus(b, mid2),
                    mid3
                );
                return [root1, root2, root3, root4];
            }

            if (E.isZero() && F.isNegative()) {
                // E=0、F<0：得到两对共轭复根。
                const sqrtAF = MathPlus.sqrt(MathPlus.minus(A, F));
                const mid0 = MathPlus.divide(
                    b,
                    MathPlus.times(a, negativeFour)
                );
                const mid1 = MathPlus.divide(
                    MathPlus.sqrt(MathPlus.times(
                        correctNonnegative(MathPlus.plus(sqrtAF, D), sqrtAF, D),
                        two
                    )),
                    MathPlus.times(a, eight)
                );
                const re1 = MathPlus.plus(mid0, mid1).re;
                const re2 = MathPlus.minus(mid0, mid1).re;
                const im = MathPlus.divide(
                    MathPlus.sqrt(MathPlus.times(
                        correctNonnegative(MathPlus.minus(sqrtAF, D), sqrtAF, D),
                        two
                    )),
                    MathPlus.times(a, eight)
                ).re;
                const root1 = new ComplexNumber([re1, im]);
                const root2 = new ComplexNumber([re1, MathPlus.minus(zero, im).re]);
                const root3 = new ComplexNumber([re2, im]);
                const root4 = new ComplexNumber([re2, MathPlus.minus(zero, im).re]);
                return [root1, root2, root3, root4];
            }

            // 退化的三角解分母 2A√A 不能用于本轮求根。
            if (A.isZero()) {
                return [];
            }
            const mid0 = MathPlus.sqrt(A);
            // 其余 Δ<0 情形通过预解三次方程的三角解构造 y1、y2、y3。
            const T = MathPlus.divide(
                MathPlus.minus(
                    MathPlus.times(B, three),
                    MathPlus.times(MathPlus.times(A, D), two)
                ),
                MathPlus.times(MathPlus.times(A, mid0), two)
            );
            let ct;
            if (!MathPlus.plus(MathPlus.abs(T), negativeOne).re.isPositive()) {
                ct = MathPlus.divide(MathPlus.arccos(T), three);
            } else {
                ct = MathPlus.divide(MathPlus.arccos(T.re.isPositive() ? one : negativeOne), three);
            }
            const cosCT = MathPlus.cos(ct);
            const sinCT = MathPlus.times(MathPlus.sin(ct), MathPlus.sqrt(three));
            const hasFourRealRoots = !E.isZero() && F.isPositive() && D.isPositive();
            const sqrtY = (term) => {
                const sum = MathPlus.plus(D, term);
                return MathPlus.sqrt(MathPlus.divide(hasFourRealRoots ? correctNonnegative(sum, D, term) : sum, three));
            };
            const y1 = sqrtY(MathPlus.times(MathPlus.times(mid0, cosCT), negativeTwo));
            const y2 = sqrtY(MathPlus.times(mid0, MathPlus.plus(cosCT, sinCT)));
            const y3 = sqrtY(MathPlus.times(mid0, MathPlus.minus(cosCT, sinCT)));

            if (hasFourRealRoots) {
                // D、F 均为正时四根均为实数；否则下方组合给出两对共轭复根。
                const mid1 = MathPlus.plus(y2, y3);
                const mid2 = MathPlus.minus(y2, y3);
                const mid3 = MathPlus.minus(
                    MathPlus.times(y1, MathPlus.sgn(E)),
                    b
                );
                const mid4 = MathPlus.minus(zero, MathPlus.plus(
                    MathPlus.times(y1, MathPlus.sgn(E)),
                    b
                ));
                const numerator1 = MathPlus.plus(mid3, mid1);
                const numerator2 = MathPlus.minus(mid3, mid1);
                const numerator3 = MathPlus.plus(mid4, mid2);
                const numerator4 = MathPlus.minus(mid4, mid2);
                const denominator = MathPlus.times(a, four);
                return [
                    MathPlus.divide(numerator1, denominator),
                    MathPlus.divide(numerator2, denominator),
                    MathPlus.divide(numerator3, denominator),
                    MathPlus.divide(numerator4, denominator)
                ];
            }

            const mid1 = MathPlus.plus(
                MathPlus.times(MathPlus.sgn(E), y1),
                y3
            );
            const mid2 = MathPlus.minus(
                MathPlus.times(MathPlus.sgn(E), y1),
                y3
            );
            const mid3 = MathPlus.minus(zero, MathPlus.plus(y2, b));
            const mid4 = MathPlus.minus(y2, b);
            const numerator1 = MathPlus.plus(mid3, mid1);
            const numerator2 = MathPlus.minus(mid3, mid1);
            const numerator3 = MathPlus.plus(mid4, mid2);
            const numerator4 = MathPlus.minus(mid4, mid2);
            const denominator = MathPlus.times(a, four);
            return [
                MathPlus.divide(numerator1, denominator),
                MathPlus.divide(numerator2, denominator),
                MathPlus.divide(numerator3, denominator),
                MathPlus.divide(numerator4, denominator)
            ];
        }

        /**
         * 分析四次及以下实系数多项式的区间、极值、拐点和根。
         *
         * @param {Array<string|number|bigint|BigNumber|ComplexNumber|Array>} list - 长度固定为 5、按降幂排列的
         *   实系数 `[a, b, c, d, e]`（对应 ax⁴ + bx³ + cx² + dx + e，低次多项式的高次项须以 0 填充）。
         *   前导零会自动降阶，消除自身舍入噪声后仍非零的虚部会拒绝整次分析，输入数组不会被排序或改写。
         * @param {{f?:string,g?:string}} [functions] - 本次系数表达式可调用的自定义函数。
         * @returns {PowerFunctionAnalysisResult} 字段固定的分析结果；低次多项式不适用的区间或点仍以
         *   `[['null','null']]` 保留，避免 UI 按次数猜测缺失字段。所有边界、坐标和根均为显示字符串。
         * @throws {Error} 系数包含复数时抛出。
         */
        static powerFunctionAnalysis(list, {f, g} = {}) {
            const result = {};
            // 保留系数的原始指令和函数环境，升精时重新求值，避免只扩展已舍入的尾数。
            const inputs = [0, 1, 2, 3, 4].map(i => MathPlus.compile(list[i]).rpn);
            const evaluate = (acc) => inputs.map(rpn => {
                const value = Public.cleanNoise(MathPlus._analysisInput(rpn, {f, g, acc}));
                if (!value.onlyReal) {
                    throw new Error('[PowerFunctionTools] Complex number appear in the input.');
                }
                return value.re;
            });
            /** @param {CheckedRoots<ComplexNumber|null>} roots */
            const formatRoots = (roots) => roots.reliable === false ? ['error'] :
                                           Public.idealizationToString(roots.filter(root => root !== null));
            const [a, b, c, d, e] = evaluate(CalcConfig.globalCalcAccuracy);
            result.equation = Public.funcToString([e, d, c, b, a], 'powerFunc');

            if (!a.isZero()) {
                // 四次函数：一阶导数的实根划分单调区间，二阶导数的实根划分凹凸区间。
                list = [a, b, c, d, e];
                let workCoeffs = list;
                const originalRoots = PowerFunctionTools._solveQuartic(list, acc => {
                    workCoeffs = evaluate(acc);
                    return workCoeffs;
                });
                // 仅复用通过校验的升精系数，避免导数与极值回代再次丢失相近根的差异。
                if (originalRoots.reliable === false) {
                    workCoeffs = list;
                }
                const valueAt = point => {
                    const x = new ComplexNumber(point, {acc: workCoeffs[0].acc});
                    return new ComplexNumber(PowerFunctionTools._getPowerFunctionValue(workCoeffs, x), {acc: a.acc});
                };
                const diff1 = PowerFunctionTools._differentiate(workCoeffs);
                const diff1Roots = PowerFunctionTools._solveCubic(diff1, acc => PowerFunctionTools._differentiate(evaluate(acc)));
                const diff2 = PowerFunctionTools._differentiate(diff1);
                const diff2Roots = PowerFunctionTools._solveQuadratic(diff2);

                if (diff1Roots.reliable === false) {
                    // 一阶导数的根无法确认时，二阶导数和原方程仍可独立分析。
                    result.range = ['error', 'error'];
                    result.increasingInterval = [['error', 'error']];
                    result.decreasingInterval = [['error', 'error']];
                    result.maximumPoint = [['error', 'error']];
                    result.minimumPoint = [['error', 'error']];
                } else if ([1, 2, 4].includes(diff1Roots.length)) {
                    const minMax = Public.idealizationToString(valueAt(diff1Roots[0]));
                    const point = Public.idealizationToString(diff1Roots[0]);
                    result.range = a.isPositive() ? [minMax, '+inf'] : ['-inf', minMax];
                    result[a.isPositive() ? 'increasingInterval' : 'decreasingInterval'] = [[point, '+inf']];
                    result[a.isPositive() ? 'decreasingInterval' : 'increasingInterval'] = [['-inf', point]];
                    result[a.isPositive() ? 'maximumPoint' : 'minimumPoint'] = [['null', 'null']];
                    result[a.isPositive() ? 'minimumPoint' : 'maximumPoint'] = [[point, minMax]];
                } else if (diff1Roots.length === 3) {
                    const [minMax1, minMax2, minMax3] = diff1Roots.map(valueAt);
                    const minMaxList = PowerFunctionTools._sort([minMax1, minMax2, minMax3]);
                    const realMinMax = Public.idealizationToString(a.isPositive() ? minMaxList[0] : minMaxList[2]);
                    result.range = a.isPositive() ? [realMinMax, '+inf'] : ['-inf', realMinMax];
                    const point1 = Public.idealizationToString(diff1Roots[0]),
                        point2 = Public.idealizationToString(diff1Roots[1]),
                        point3 = Public.idealizationToString(diff1Roots[2]);
                    result[a.isPositive() ? 'increasingInterval' : 'decreasingInterval'] = [[point1, point2], [point3, '+inf']];
                    result[a.isPositive() ? 'decreasingInterval' : 'increasingInterval'] = [['-inf', point1], [point2, point3]];
                    result[a.isPositive() ? 'maximumPoint' : 'minimumPoint'] = [[point2, Public.idealizationToString(minMax2)]];
                    result[a.isPositive() ? 'minimumPoint' : 'maximumPoint'] = [
                        [point1, Public.idealizationToString(minMax1)],
                        [point3, Public.idealizationToString(minMax3)]
                    ];
                }

                if ([1, 3].includes(diff2Roots.length)) {
                    result[a.isPositive() ? 'convexInterval' : 'concaveInterval'] = [['null', 'null']];
                    result[a.isPositive() ? 'concaveInterval' : 'convexInterval'] = [['-inf', '+inf']];
                    result.inflectionPoint = [['null', 'null']];
                } else if (diff2Roots.length === 2) {
                    const point1 = Public.idealizationToString(diff2Roots[0]),
                        point2 = Public.idealizationToString(diff2Roots[1]);
                    result[a.isPositive() ? 'convexInterval' : 'concaveInterval'] = [[point1, point2]];
                    result[a.isPositive() ? 'concaveInterval' : 'convexInterval'] = [['-inf', point1], [point2, '+inf']];
                    result.inflectionPoint = [
                        [point1, Public.idealizationToString(valueAt(diff2Roots[0]))],
                        [point2, Public.idealizationToString(valueAt(diff2Roots[1]))]
                    ];
                }

                result.roots = formatRoots(originalRoots);
                return result;
            }

            if (!b.isZero()) {
                // 三次函数：一阶导数决定极值，唯一的二阶导数根给出拐点。
                list = [b, c, d, e];
                const diff1 = PowerFunctionTools._differentiate(list);
                const diff1Roots = PowerFunctionTools._solveQuadratic(diff1);
                const diff2 = PowerFunctionTools._differentiate(diff1);
                const diff2Roots = PowerFunctionTools._solveLinear(diff2);
                result.range = ['-inf', '+inf'];

                if ([1, 3].includes(diff1Roots.length)) {
                    result[b.isPositive() ? 'increasingInterval' : 'decreasingInterval'] = [['-inf', '+inf']];
                    result[b.isPositive() ? 'decreasingInterval' : 'increasingInterval'] = [['null', 'null']];
                    result.maximumPoint = [['null', 'null']];
                    result.minimumPoint = [['null', 'null']];
                } else {
                    const point1 = Public.idealizationToString(diff1Roots[0]),
                        point2 = Public.idealizationToString(diff1Roots[1]);
                    result[b.isPositive() ? 'increasingInterval' : 'decreasingInterval'] = [['-inf', point1], [point2, '+inf']];
                    result[b.isPositive() ? 'decreasingInterval' : 'increasingInterval'] = [[point1, point2]];
                    result[b.isPositive() ? 'maximumPoint' : 'minimumPoint'] = [[point1, Public.idealizationToString(PowerFunctionTools._getPowerFunctionValue(list, diff1Roots[0]))]];
                    result[b.isPositive() ? 'minimumPoint' : 'maximumPoint'] = [[point2, Public.idealizationToString(PowerFunctionTools._getPowerFunctionValue(list, diff1Roots[1]))]];
                }

                const point = Public.idealizationToString(diff2Roots[0]);
                result[b.isPositive() ? 'convexInterval' : 'concaveInterval'] = [['-inf', point]];
                result[b.isPositive() ? 'concaveInterval' : 'convexInterval'] = [[point, '+inf']];
                result.inflectionPoint = [[point, Public.idealizationToString(PowerFunctionTools._getPowerFunctionValue(list, diff2Roots[0]))]];

                result.roots = formatRoots(PowerFunctionTools._solveCubic(list, acc => evaluate(acc).slice(1)));
                return result;
            }

            if (!c.isZero()) {
                // 二次函数：顶点决定值域与单调性，二阶导数符号决定全区间凹凸性。
                list = [c, d, e];
                const diff1 = PowerFunctionTools._differentiate(list);
                const diff1Roots = PowerFunctionTools._solveLinear(diff1);
                const point = Public.idealizationToString(diff1Roots[0]);
                const minMax = Public.idealizationToString(PowerFunctionTools._getPowerFunctionValue(list, diff1Roots[0]));
                result.range = c.isPositive() ? [minMax, '+inf'] : ['-inf', minMax];
                result[c.isPositive() ? 'increasingInterval' : 'decreasingInterval'] = [[point, '+inf']];
                result[c.isPositive() ? 'decreasingInterval' : 'increasingInterval'] = [['-inf', point]];
                result[c.isPositive() ? 'maximumPoint' : 'minimumPoint'] = [['null', 'null']];
                result[c.isPositive() ? 'minimumPoint' : 'maximumPoint'] = [[point, minMax]];
                result[c.isPositive() ? 'convexInterval' : 'concaveInterval'] = [['null', 'null']];
                result[c.isPositive() ? 'concaveInterval' : 'convexInterval'] = [['-inf', '+inf']];
                result.inflectionPoint = [['null', 'null']];

                const roots = [];
                const originalRoots = PowerFunctionTools._solveQuadratic(list);
                for (let i = 0; i < Math.min(2, originalRoots.length); i++) {
                    roots.push(Public.idealizationToString(originalRoots[i]));
                }
                result.roots = roots;
                return result;
            }

            if (!d.isZero()) {
                // 一次函数由斜率符号决定全区间单调性，不存在有限极值或拐点。
                list = [d, e];
                result.range = ['-inf', '+inf'];
                result[d.isPositive() ? 'increasingInterval' : 'decreasingInterval'] = [['-inf', '+inf']];
                result[d.isPositive() ? 'decreasingInterval' : 'increasingInterval'] = [['null', 'null']];
                result.maximumPoint = [['null', 'null']];
                result.minimumPoint = [['null', 'null']];
                result.convexInterval = [['null', 'null']];
                result.concaveInterval = [['null', 'null']];
                result.inflectionPoint = [['null', 'null']];
                result.roots = Public.idealizationToString(PowerFunctionTools._solveLinear(list));
                return result;
            }

            const num = Public.idealizationToString(e);
            result.range = [num, num];
            result.increasingInterval = [['null', 'null']];
            result.decreasingInterval = [['null', 'null']];
            result.maximumPoint = [['null', 'null']];
            result.minimumPoint = [['null', 'null']];
            result.convexInterval = [['null', 'null']];
            result.concaveInterval = [['null', 'null']];
            result.inflectionPoint = [['null', 'null']];
            result.roots = [e.isZero() ? 'anyRealNumber' : 'null'];
            return result;
        }
    }

    /**
     * 计算复数的 n 次方根。
     *
     * @class RadicalFunctionTools
     */
    class RadicalFunctionTools {
        /**
         * 阻止实例化静态工具类。
         *
         * @throws {Error} 始终抛出。
         */
        constructor() {
            throw new Error('[RadicalFunctionTools] RadicalFunctionTools is a static class and should not be instantiated.');
        }

        /**
         * 根据极坐标形式生成复数 n 次方根的通式和求值函数。
         *
         * @private
         * @param {ComplexNumber|string|number} z - 任意实数或复数被开方数；转换后使用它的模和主辐角
         *   构造根族，零值会自然得到零模长。
         * @param {ComplexNumber|string|number} n - 已由上层验证的正整数根指数；该私有方法依赖此约束，
         *   用它计算 `1 / n`、根间角距及 `k` 的有效范围。
         * @returns {[string, function(ComplexNumber|string|number): ComplexNumber]} 二元组：第 0 项是包含
         *   `[k]` 和 `[toPolar]` 内部词元的根通式；第 1 项是同步求值函数，接收根序号 `k` 并返回
         *   `r^(1/n) ∠ ((arg(z)+2kπ)/n)`，相差 `n` 的整数序号会得到同一个根。
         */
        static _generalFormula(z, n) {
            z = new ComplexNumber(z);
            n = new ComplexNumber(n);

            // 若 z=r·e^(iθ)，则第 k 个 n 次方根为 r^(1/n)·e^(i(θ+2kπ)/n)。
            const realPow = MathPlus.divide(1, n);
            const r = MathPlus.abs(z);
            const arg = MathPlus.arg(z);
            const length = MathPlus.pow(r, realPow);
            const argumentConstant = MathPlus.times(realPow, arg);
            const argumentConstantK = MathPlus.times(
                MathPlus.times(2, BigNumber.approximateConstant(CalcConfig.constants.pi)),
                realPow
            );
            const lengthPart = Public.idealizationToString(length);
            const argumentPart = Public.funcToString([argumentConstant, argumentConstantK], 'powerFunc', '[k]');

            let formula;
            if (lengthPart.includes('E')) {
                formula = `(${lengthPart})`;
            } else {
                formula = lengthPart;
            }
            formula += `[toPolar](${argumentPart})`;

            return [
                formula,
                (x) => MathPlus.toPolar(
                    length,
                    MathPlus.plus(argumentConstant, MathPlus.times(x, argumentConstantK))
                )
            ];
        }

        /**
         * 计算复数的 n 次方根通式、索引范围和有限数量的数值解。
         *
         * @param {ComplexNumber|string|number} z - 可解析为实数或复数的被开方数；结果对象同时保留
         *   规范化后的 `z` 字符串、通式以及按 `k` 排列的数值根。
         * @param {ComplexNumber|string|number} n - 消除虚部自身舍入噪声后须为纯实数，再经整数修正成为严格正整数；`n` 个不同根中
         *   最多展示 `CalcConfig.RADICAL_FUNCTION_MAX_SHOW_RESULTS` 个，其余通过 `overflow` 标记。
         * @param {{f?:string,g?:string}} [functions] - 被开方数和根指数可调用的自定义函数。
         * @returns {{z:string, n:string, formula:string, kRange:[string,string], numericalResults:Array<string>, overflow:boolean}}
         *   固定结构的根分析结果：`z`、`n` 是规范化输入；`formula` 是含 `[k]` 的极坐标通式；
         *   非零被开方数的 `kRange` 为 `['0', String(n-1)]`，`numericalResults[i]` 对应 `k=i`；
         *   超过展示上限时 `overflow` 为 true。被开方数为零时通式和数值根均为零，
         *   `kRange` 为 `['0', '0']`，`overflow` 为 false。
         * @throws {Error} n 不是正整数时抛出。
         */
        static radicalFunctionAnalysis(z, n, {f, g} = {}) {
            // 开方会放大零点附近的残差，通式与数值解须基于同一个修正后的被开方数。
            z = Public.cleanNoise(MathPlus.calc(z, {f, g})[0]);
            n = Public.realInputCorrect(MathPlus.calc(n, {f, g})[0]);

            // 仅对近似值修正整数噪声，带原分数的次数必须整除。
            if (!n.onlyReal) {
                throw new Error('[RadicalFunctionTools] n can only be a positive integer.');
            }
            n = Public.integerCorrect(n);
            if (!n.re.isInteger() || !n.re.isPositive()) {
                throw new Error('[RadicalFunctionTools] n can only be a positive integer.');
            }
            if (z.isZero()) {
                return {
                    z: '0',
                    n: Public.idealizationToString(n),
                    formula: '0',
                    kRange: ['0', '0'],
                    numericalResults: ['0'],
                    overflow: false
                };
            }

            const result = {};
            result.z = Public.idealizationToString(z);
            result.n = Public.idealizationToString(n);
            const innerResult = RadicalFunctionTools._generalFormula(z, n);
            result.formula = innerResult[0];
            result.kRange = ['0', MathPlus.minus(n, 1).toString()];
            let count;
            if (MathPlus.minus(n, CalcConfig.RADICAL_FUNCTION_MAX_SHOW_RESULTS).re.isPositive()) {
                count = CalcConfig.RADICAL_FUNCTION_MAX_SHOW_RESULTS;
                result.overflow = true;
            } else {
                count = n;
                result.overflow = false;
            }
            result.numericalResults = Public.idealizationToString(
                Public.functionValueList(innerResult[1], 0, 1, MathPlus.minus(count, 1))
            );
            return result;
        }
    }

    /**
     * 在指定范围内生成函数 f 和 g 的值列表。
     *
     * @class FuncValueListTools
     */
    class FuncValueListTools {
        /**
         * 阻止实例化静态工具类。
         *
         * @throws {Error} 始终抛出。
         */
        constructor() {
            throw new Error('[FuncValueListTools] FuncValueListTools is a static class and should not be instantiated.');
        }

        /**
         * 在实数闭区间内生成可能相互引用的 f(x) 和 g(x) 值列表。
         *
         * @param {string} f - 使用内部词元书写的 `f(x)` 函数体；可通过 `g` 调用 `g`，
         *   单点求值失败只在 `f` 结果的同一位置写入 `error`。
         * @param {string} g - 使用内部词元书写的 `g(x)` 函数体；可通过 `f` 调用 `f`，
         *   其失败位置与 `f` 独立记录。
         * @param {string|number|bigint|BigNumber|ComplexNumber} start - 实数采样起点；可传实数表达式，
         *   仅消除虚部自身噪声后校验实数类型，且不得大于 `end`。
         * @param {string|number|bigint|BigNumber|ComplexNumber} step - 严格大于零的纯实步长；决定显示点间距。
         *   达到最大展示数量时停止继续分配，并在结果尾部放置省略标记。
         * @param {string|number|bigint|BigNumber|ComplexNumber} end - 闭区间实数终点；
         *   仅计算按步长实际到达且不大于它的点，不会为了包含终点而改变最后一步。
         * @returns {{varList:Array<string>, f:Array<string>, g:Array<string>}} 三个索引对齐的显示数组：
         *   `varList[i]` 是采样自变量，`f[i]`、`g[i]` 是对应函数值或 `error`。超出展示上限时
         *   `varList` 末尾追加 `[print_content_omit]`，两个函数数组同位置追加 `[not_applicable]`。
         * @throws {Error} 边界或步长不是有效实数时抛出。
         */
        static valueList(f, g, start, step, end) {
            return this._sample(f, g, start, step, end).next().value;
        }

        /**
         * 在 Worker 中分批采样，让取消消息能在相邻批次之间生效。
         *
         * @param {string} f - 使用内部词元书写的 `f(x)` 函数体。
         * @param {string} g - 使用内部词元书写的 `g(x)` 函数体。
         * @param {string|number|bigint|BigNumber|ComplexNumber} start - 闭区间的实数起点。
         * @param {string|number|bigint|BigNumber|ComplexNumber} step - 严格大于零的实数步长。
         * @param {string|number|bigint|BigNumber|ComplexNumber} end - 闭区间的实数终点。
         * @param {{isCancelled: function(): boolean, throwIfCancelled: function(): void}} cancellationSignal -
         *   Worker 注入的取消信号。任务已取消时，`throwIfCancelled()` 抛出 `CancellationError`。
         * @returns {Promise<{varList:Array<string>, f:Array<string>, g:Array<string>}>} 采样结果，格式与 `valueList` 一致。
         */
        static async valueListCancellable(f, g, start, step, end, cancellationSignal) {
            const batchTime = 16;
            let deadline = performance.now() + batchTime;
            cancellationSignal.throwIfCancelled();
            const sampling = this._sample(f, g, start, step, end, () => performance.now() >= deadline);
            let batch = sampling.next();
            while (!batch.done) {
                // 让出一个任务，使 Worker 能处理排队的取消消息。
                await new Promise(resolve => setTimeout(resolve, 0));
                cancellationSignal.throwIfCancelled();
                deadline = performance.now() + batchTime;
                batch = sampling.next();
            }
            return batch.value;
        }

        /**
         * 同步与可取消数表共用的采样循环，每个函数体在采样前至多编译一次。
         *
         * @private
         * @param {string} f - 使用内部词元书写的 `f(x)` 函数体。
         * @param {string} g - 使用内部词元书写的 `g(x)` 函数体。
         * @param {string|number|bigint|BigNumber|ComplexNumber} start - 闭区间的实数起点，必须不大于 `end`。
         * @param {string|number|bigint|BigNumber|ComplexNumber} step - 严格大于零的实数步长。
         * @param {string|number|bigint|BigNumber|ComplexNumber} end - 闭区间的实数终点。
         * @param {function(): boolean} [onStep] - 每个采样点完成后调用；返回 `true` 时暂停，等待下一次 `next()`。
         * @yields {undefined} 到达批次边界时让出控制权。
         * @returns {Generator<undefined, {varList:Array<string>, f:Array<string>, g:Array<string>}, void>} 采样生成器；
         *   完成时的 `value` 是与 `valueList` 相同的三个结果数组。
         * @throws {Error} 推进生成器时，范围或步长不满足实数采样要求则抛出。
         */
        static* _sample(f, g, start, step, end, onStep) {
            const acc = CalcConfig.globalCalcAccuracy;
            const formatOptions = {acc: CalcConfig.outputAccuracy, printMode: CalcConfig.globalPrintMode};
            const rangeCodes = [start, step, end].map(expr => MathPlus.compile(expr, {acc}).rpn);

            // 范围表达式和逐点求值共用编译结果，未被引用的无效函数只影响自身一列。
            const compileBody = (body) => {
                if (body == null || (typeof body === 'string' && body.trim() === '')) {
                    return undefined;
                }

                try {
                    return MathPlus.compile(body, {acc});
                } catch {
                    return undefined;
                }
            };
            const compiledF = compileBody(f);
            const compiledG = f === g ? compiledF : compileBody(g);
            const evaluateRange = precision => {
                const context = {f: compiledF, g: compiledG, acc: precision};
                const [left, increment, right] = rangeCodes.map(rpn => MathPlus._analysisInput(rpn, context));
                return [Public.cleanNoise(left), Public.realInputCorrect(increment), Public.cleanNoise(right)];
            };

            [start, step, end] = evaluateRange(acc);
            if (!start.onlyReal || !step.onlyReal || !end.onlyReal) {
                throw new Error('[FuncValueListTools] Complex number appear in the input.');
            }
            const range = MathPlus.minus(end, start);
            if (range.re.isNegative()) {
                throw new Error('[FuncValueListTools] The initial value is greater than the termination value.');
            }
            // 单点区间只检查原步长的正负；需要推进时，舍入残差不能充当步长。
            if (!step.re.isPositive() || (!range.isZero() && Public.cleanNoise(step.re).isZero())) {
                throw new Error('[FuncValueListTools] Step size less than or equal to 0.');
            }

            const varList = [];
            const resultF = [];
            const resultG = [];
            const maxCount = CalcConfig.VALUE_LIST_MAX_SHOW_RESULTS;

            const contextF = {g: compiledG, acc};
            const contextG = {f: compiledF, acc};

            // 每个采样点只更新代入值；另一函数的编译结果随上下文复用。
            const formatValue = (compiled, context, unknown) => {
                if (compiled === undefined) {
                    return 'error';
                }
                try {
                    context.unknown = unknown;
                    return Public.idealizationToString(MathPlus.evalRPN(compiled.rpn, context), formatOptions);
                } catch {
                    return 'error';
                }
            };

            let k = 0;
            let offset = new ComplexNumber(0, {acc});
            let currentX = start;
            // 从两侧接近终点时都要复核。额外八位覆盖噪声保护位和三位采样序号，
            // 使当前精度下真实存在的微小间隔不会被当成舍入残差。
            const reachesEndpoint = () => {
                if (k === 0 || [start, step, end].every(value => value.re.noiseMag === -Infinity)) {
                    return false;
                }

                const checkAcc = acc + 8;
                const [left, increment, right] = evaluateRange(checkAcc);
                const distance = MathPlus.times(increment, new BigNumber(k, {acc: checkAcc}));
                return Public.cleanNoise(MathPlus.minus(distance, MathPlus.minus(right, left))).isZero()
                    && Public.cleanNoise(MathPlus.minus(MathPlus.plus(left, distance), right)).isZero();
            };

            while (true) {
                // 两项都要检查，防止加法舍入回终点或区间长度舍入放过越界点。
                const offsetDiff = MathPlus.minus(offset, range).re;
                const sampleDiff = MathPlus.minus(currentX, end).re;
                const atEnd = (offsetDiff.isZero() && sampleDiff.isZero())
                    || (Public.cleanNoise(offsetDiff).isZero() && Public.cleanNoise(sampleDiff).isZero()
                        && reachesEndpoint());
                if (!atEnd && (offsetDiff.isPositive() || sampleDiff.isPositive())) {
                    break;
                }
                if (k === maxCount) {
                    varList.push('[print_content_omit]');
                    resultF.push('[not_applicable]');
                    resultG.push('[not_applicable]');
                    break;
                }

                // 显示和代入共用确认后的终点。
                const sample = atEnd ? end : Public.cleanNoise(currentX);
                varList.push(Public.idealizationToString(sample, formatOptions));
                resultF.push(formatValue(compiledF, contextF, sample));
                resultG.push(formatValue(compiledG, contextG, sample));
                if (atEnd) {
                    break;
                }

                k++;
                // 用 start + k * step 替代连续累加，消除长区间误差漂移。
                offset = MathPlus.times(step, new BigNumber(k, {acc}));
                currentX = MathPlus.plus(start, offset);
                if (onStep?.()) {
                    yield;
                }
            }

            return {
                varList,
                f: resultF,
                g: resultG
            };
        }
    }

    /**
     * 使用单次调用参数封装计算核心，不修改全局精度配置。
     *
     * @class CalcTools
     */
    class CalcTools {
        /**
         * 阻止实例化静态工具类。
         *
         * @throws {Error} 始终抛出。
         */
        constructor() {
            throw new Error('[CalcTools] CalcTools is a static class and should not be instantiated.');
        }

        /**
         * 使用独立的计算与输出精度计算表达式；这些选项只作用于本次调用。
         *
         * @param {string|number|bigint|BigNumber|ComplexNumber} expr - 内部数学表达式或数值；其规范化
         *   表达式会与结果一并返回。
         * @param {object} [options={}] - 只覆盖本次调用的计算、格式化和自定义函数上下文；不会修改
         *   `CalcConfig`，适合并发 Worker 任务使用。
         * @param {'algebra'|'polar'} [options.printMode=CalcConfig.globalPrintMode] - 最终字符串中的复数表示法；
         *   `outputMode='mid'` 返回内部值时不进行这一步格式化。
         * @param {number} [options.calcAcc=CalcConfig.globalCalcAccuracy] - 本次解析和中间运算使用的正整数
         *   有效位数；应不超过配置允许的计算上限。
         * @param {number} [options.outputAcc=CalcConfig.outputAccuracy] - 最终显示精度；支持绝对位数、
         *   `(0, 1)` 比例以及非正的“保持计算精度”语义。
         * @param {'calc'|'syntaxCheck'} [options.calcMode='calc'] - `calc` 计算表达式；`syntaxCheck` 对字符串
         *   执行词法和语法校验，返回规范化表达式与零占位结果。
         * @param {'output'|'mid'} [options.outputMode='output'] - `output` 返回格式化字符串；`mid` 返回
         *   可供后续高精度运算使用的内部结果，调用方不可假定二者类型相同。
         * @param {string} [options.f] - 可供表达式 `f` 调用的函数体；可引用 `[x]` 和 `g`。
         * @param {string} [options.g] - 可供表达式 `g` 调用的函数体；可引用 `[x]` 和 `f`。
         * @returns {{result:string|[[number,bigint,number],[number,bigint,number]], expr:string, noiseMag?:[number,number]}}
         *   `result` 在 `outputMode='output'` 时是格式化字符串，在 `mid` 时是实部、虚部各自的
         *   `[power,mantissa,acc]` 元组，并额外返回 `noiseMag` 以恢复两分量的噪声状态；
         *   `expr` 始终是语法解析后的规范化内部表达式，可用于回显或再次计算。
         */
        static exec(expr, {
            printMode = CalcConfig.globalPrintMode,
            calcAcc = CalcConfig.globalCalcAccuracy,
            outputAcc = CalcConfig.outputAccuracy,
            calcMode = 'calc',
            outputMode = 'output',
            f, g
        } = {}) {
            let effectiveOutputAcc = outputAcc;
            if (effectiveOutputAcc > 1 && effectiveOutputAcc > calcAcc) {
                effectiveOutputAcc = calcAcc;
            }

            const [value, normalizedExpr] = MathPlus.calc(expr, {
                f: f,
                g: g,
                mode: calcMode,
                acc: calcAcc
            });

            if (outputMode === 'output') {
                return {
                    result: Public.idealizationToString(value, {acc: effectiveOutputAcc, printMode}),
                    expr: normalizedExpr
                };
            }
            return {
                result: value.valueOf(),
                expr: normalizedExpr,
                noiseMag: [value.re.noiseMag, value.im.noiseMag]
            };
        }
    }

    window.BigNumber = BigNumber;
    window.ComplexNumber = ComplexNumber;
    window.MathPlus = MathPlus;
    window.StatisticsTools = StatisticsTools;
    window.PowerFunctionTools = PowerFunctionTools;
    window.RadicalFunctionTools = RadicalFunctionTools;
    window.FuncValueListTools = FuncValueListTools;
    window.CalcTools = CalcTools;
})();