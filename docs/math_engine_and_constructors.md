# 计算引擎与数值构造器

以下接口以 `dist/Whalgebra.html` 的发行版为准。示例在计算器页面控制台运行。

## MathPlus.calc：表达式求值

`MathPlus.calc(expr, options)` 返回 `[ComplexNumber, canonicalExpr]`。`unknown` 为 `[x]` 的代入值，`f`、`g` 为单参数函数体。`acc` 默认为当前全局计算有效位数，`mode` 默认为 `"calc"`。用 `mode: "syntaxCheck"` 检查**字符串表达式**时，仅规范化语法并返回零占位；直接传入数值时仍返回该数值。

```javascript
const [value] = MathPlus.calc("f(3)+g(2)", {
    f: "[x]^2+1",
    g: "2[x]",
    acc: 60
});
console.log(value.toString()); // "14"

const [, normalized] = MathPlus.calc("2(3+4", { mode: 'syntaxCheck' });
console.log(normalized); // "2[cdot](3+4)"
```

解析器支持隐式乘法、末尾括号补全、绝对值、科学记数法和函数嵌套。`canonicalExpr` 使用内部词元，不一定与输入文本相同。函数可以互相引用，但递归环会报错。输入错误和数学错误通过异常报告。

非法词元、分隔符错位等解析器识别的语法错误使用 `ExpressionSyntaxError` 作为错误名称。通过 `WorkerTools.exec` 调用时，仍可用 `error.name` 识别该错误。

### 容易混淆的写法

隐式乘法的[优先级](./configuration_and_utilities.md#tokenconfig-与-publicgettokeninfo)高于科学记数 `E` 和显式乘除。可以查看返回的 `expr` 来确认分组。下表使用普通档和代数形式。

| 输入 | 规范化表达式 | 结果 |
| --- | --- | --- |
| `1/2(2+3)` | `1/(2[cdot](2+3))` | `0.1` |
| `1/2*(2+3)` | `1/2*(2+3)` | `2.5` |
| `1E-300[i]` | `1E(-300[cdot][i])` | 指数为 `-300i`，结果为复数 |
| `1E-300*[i]` | `1E-300*[i]` | 虚部系数为 `1E-300` 的纯虚数 |

若要给科学记数法写出的系数乘上变量或虚数单位，请显式写 `*`。例如 `im(1+1E-300*[i])` 得到 `1E-300`。绝对值内部的隐式乘法分母在闭合竖线前补齐括号，例如 `|1/2[x]|+1` 规范化为 `|1/(2[cdot][x])|+1`。

用 `calcMode: "syntaxCheck"` 可以单独检查接口如何解析输入。下例省略了末尾的右括号。

```javascript
const parsed = await WorkerTools.exec("2(3+4", { calcMode: "syntaxCheck" });
console.log(parsed.expr); // "2[cdot](3+4)"
console.log((await WorkerTools.exec(parsed.expr)).result); // "14"
```

## 编译与复用

同一个表达式需要多次求值时，用 `MathPlus.compile(expr)` 取得规范化表达式 `expr` 和逆波兰指令 `rpn`。`MathPlus.evalRPN(rpn, context)` 执行指令并返回 `ComplexNumber`，每次可独立指定 `unknown`、`acc` 及 `f`、`g`。函数体可传原始表达式或 `compile` 的返回对象。

```javascript
const compiled = MathPlus.compile("2[x]+1");
console.log(compiled.expr); // "2[cdot][x]+1"
console.log(MathPlus.evalRPN(compiled.rpn, { unknown: 3, acc: 60 }).toString()); // "7"
```

字符串编译结果不绑定变量、函数或求值精度。内部按最近使用顺序缓存两份字符串函数体，缓存命中后仍使用本次上下文求值。直接向 `compile` 传入数值时，指令保留原数值操作数，`acc` 只影响编译对象的回显文本；数值已损失的有效位数不会因再次求值而恢复。

## 常用语法与静态方法

| 功能 | 表达式示例 | 对应静态方法 |
| --- | --- | --- |
| 四则与余数 | `2+3*4`、`7mod3` | `plus`、`minus`、`times`、`divide`、`mod` |
| 幂与根 | `2^10`、`sqrt(-1)`、`nroot(16,4)` | `pow`、`sqrt`、`cbrt`、`nroot` |
| 指数和对数 | `exp(1)`、`ln([e])`、`log(2,8)` | `exp`、`ln`、`lg`、`log` |
| 三角与反三角 | `sin([pi]/6)`、`arctan(1)` | `sin`、`cos`、`tan`、`arcsin`、`arccos`、`arctan` |
| 双曲与反双曲 | `sh(1)`、`arsh(1)` | `sh`、`ch`、`th`、`arsh`、`arch`、`arth` |
| 复数分量 | `re(3+4[i])`、`abs(3+4[i])` | `re`、`im`、`conj`、`abs`、`arg`、`sgn` |
| 阶乘与伽马 | `5!`、`[gamma](5)` | `fact`、`gamma` |
| 取整 | `floor(1.5)`、`ceil(1.5)` | `floor`、`ceil` |
| 角度与极坐标 | `sin(30[degree])`、`2[toPolar]0` | `degree`、`toPolar` |

`log(a,b)` 表示以 `a` 为底、`b` 为真数；`nroot(a,b)` 表示 `a` 的 `b` 次根的一个结果，分支沿用 `pow`，负实数的奇次根优先取实根。枚举全部正整数次复根使用 [RadicalFunctionTools](./advanced_analysis_tools.md)。三角函数和极坐标辐角均以弧度计，角度输入需显式使用 `[degree]`。

全部静态方法的计算原理、逐项示例和分支限制见 [MathPlus 函数说明](./mathplus_functions.md)。

静态数学方法通常返回 `ComplexNumber`，参数可用数值、数值字符串或数值对象。表达式字符串应先交给 `MathPlus.calc`，不要把 `"2+3"` 当普通数值传给构造器或算术方法。

## BigNumber：十进制数

`new BigNumber(x, options)` 接受 `acc`、`pow`（默认 `0`）和 `noiseMag`。内部表示为 `mantissa × 10^power`，其中 `mantissa` 为 `bigint`、`power` 为安全整数，`acc` 为有效位数，`noiseMag` 跟踪舍入噪声量级。支持十进制/科学记数法字符串、有限 `number`、`bigint`、已有实例、`[power, mantissa, acc?]` 元组和 `{ power, mantissa, acc }` 对象。元组和普通对象的整数尾数会转换为 `bigint`，按目标精度舍入并移除尾随零。

科学记数法的指数只接受可带正负号的整数。字符串舍入后的数量级低于 `CalcConfig.MIN_INPUT_EXPONENT` 时按零处理，归一化指数高于 `CalcConfig.MAX_INPUT_EXPONENT` 时抛错；这些输入限制与内部元组的安全整数指数范围不同。

复制 `BigNumber` 零值时，`pow` 缩放后的内部指数仍归一化为 `0`。复制非零值时，缩放后的指数必须是安全整数。

```javascript
const a = new BigNumber("12345678901234567890.125", { acc: 30 });
console.log(a.toString({ mode: 'normal' })); // "12345678901234567890.125"
console.log(new BigNumber("12.34", { acc: 30 }).valueOf()); // [-2, 1234n, 30]
console.log(new BigNumber("3.14159265").toString({ acc: 5 })); // "3.1416"
```

常用实例方法包括 `isZero()`、`isPositive()`、`isNegative()`、`isInteger()`、`toString()` 和 `valueOf()`。`isInteger()` 优先检查原分数的分子能否被分母整除。没有原分数时，它只检查当前十进制值，不做噪声校正。

数量级通过静态方法 `BigNumber.getMag(value)` 获取，零返回 `-Infinity`；`BigNumber.decimalLengthBigInt(n)` 返回整数绝对值的十进制位数（零为 1），`BigNumber.pow10(n)` 返回非负整数次的 `10n` 幂。

`BigNumber.approximateConstant(tuple, acc)` 从内部元组构造实数。它以元组原始指数减一作为初始 `noiseMag`，构造时再计入目标精度造成的舍入噪声。

`toString({ acc, mode })` 的 `mode` 可取 `auto`、`normal`、`scientific`。`valueOf()` **返回内部元组，不是原生 Number**；请通过 `MathPlus` 运算，不要使用 JavaScript 的 `+` 等操作符组合这些对象。高精度输入优先用字符串或 `bigint`，已经在原生浮点计算中损失的位数无法恢复。

## ComplexNumber：复数

`new ComplexNumber(x, options)` 同样接受 `acc`、`pow` 和 `noiseMag`。支持 `"3+4[i]"`、`"3+4i"` 等复数字符串、实数、`BigNumber`、`[real, imag]`、内部元组和已有复数实例。`re`、`im` 均为 `BigNumber`，`onlyReal` 表示虚部为零，分量精度按较低值对齐。

```javascript
const z = new ComplexNumber("3+4[i]", { acc: 50 });
console.log(z.toString({ printMode: 'algebra' })); // "3+4[i]"
console.log(z.toString({ printMode: 'polar', acc: 10 })); // "5[toPolar]0.927295218"
console.log(MathPlus.abs(z).toString()); // "5"
```

`valueOf()` 返回 `[[re.power,re.mantissa,re.acc], [im.power,im.mantissa,im.acc]]`，可交回构造器继续计算。元组含 `bigint`，不能直接用 `JSON.stringify` 序列化；它也不包含 `noiseMag`，不应当作完整误差状态快照。

## 噪声状态与对象传递

数值实例按只读约定使用，运算可能直接复用已有实例；字段没有被冻结，调用方不应改写 `power`、`mantissa`、`acc`、`noiseMag` 或复数分量。

`noiseMag` 是绝对十进制噪声量级上界，`-Infinity` 表示当前没有记录到截断或舍入噪声；它与有效位数 `acc` 分开维护。输入未发生舍入时可保留 `-Infinity`，有限精度舍入和算术运算会更新噪声。加法因量级差过大而直接返回较大项时，也会将被舍弃项计入结果噪声。

复制 `BigNumber` 或 `ComplexNumber` 实例会继承噪声；通过 `pow` 选项进行十进制缩放时，噪声量级相应平移。`ComplexNumber` 的 `noiseMag` 选项还接受 `[realNoise, imagNoise]`，分别指定两分量的噪声。

若除法保留了[未舍入的原分数](./mathplus_functions.md#四则运算中的精确分数)，同精度复制且未缩放、未覆盖噪声时会一并保留。后续四则运算可以从原分数直接得到精确整数或有限小数，此时清除之前的舍入噪声。例如 `1/3*3-1` 的内部尾数为 `0n`，`noiseMag` 为 `-Infinity`。跨 Worker 传递的 `mid` 结果保留十进制值和噪声，不包含原分数。

内置近似常量、乘方快路径和级数截断都会记录噪声。零分量统一使用 `-Infinity`。只从 `valueOf()` 的元组重建会丢失这些信息，尤其会影响近似 π 的整数倍角度归约。需要跨 Worker 传递数值时，`CalcTools.exec(..., { outputMode: 'mid' })` 和对应的 `WorkerTools.exec` 会同时返回 `result` 元组和 `noiseMag` 数组，可用 `new ComplexNumber(result, { noiseMag })` 恢复。跨 Worker 传递已有类实例会丢失原型，应使用该元组协议。字符串只保留文本表示，提高 `acc` 无法恢复已经丢失的信息。

## 操作数复核与精度上限

若去噪可能改变零点、支割线或整数极点的判断，`MathPlus._verifyOperand` 以 `min(2 × acc, MAX_GLOBAL_CALC_ACCURACY)` 复算对应的子表达式，复算过程中不再递归升精。36 位升至 72 位，110 至 219 位升至 220 位，已经达到或超过上限时不再复算。复核范围包括 `/` 和 `mod` 的除数，以及对数、幂、根、辐角、`arcsin`、`arccos`、`arth`、阶乘和 Γ 函数的参数。多项式系数、数表范围与统计样本的可疑零值也共用这一上限。

在 220 位下，若相消残差与精确小量相加减后仍可能被去噪，普通表达式会暂存该精确项。它可经加减乘传递到复数分量，仅在操作数复核时用于判断可能被清零的分量，原始运算结果保持不变。没有足够依据时仍按当前噪声判定。[220 位统计样本](./advanced_analysis_tools.md#统计statisticstools)的整条表达式及其内部操作数均跳过复核。

```javascript
// 在精度上限处，除数保留相消后加入的精确小量。
const remainder = await WorkerTools.exec("5E-219mod(log(2,8)-3+3E-219)", {
    calcAcc: 220, outputAcc: 12
});
console.log(remainder.result); // "2E-219"
```

复核沿用本次变量和函数定义，结果回到请求精度。例如在 36 位下，`1/(1/3*3-1)` 报除零错误，而 `1/(1/3*3-1+1E-33)` 保留相消后的非零量，得到 `1E+33`。直接传入已计算的数值时无法复算原表达式。

## 精度与显示

核心默认计算精度为 220，输出策略为 `0.9`；界面初始化会应用用户保存的精度档位。需要稳定、可复现的示例时，显式指定精度和显示模式。

`MathPlus.calc` 的 `acc` 控制计算精度；`toString({ acc })` 控制显示有效位数。`CalcTools.exec` 还支持输出比例和底噪归整，参数见[分析工具文档](./advanced_analysis_tools.md)。增加显示位数不会提高已有结果的计算精度，数值算法也可能因输入过大或精度不可靠而拒绝计算。

全局上限与算法内部工作精度不同：基础常数保存 440 位，若干超越函数使用额外保护位，阶乘按系数集与输入规模选择工作精度，最终仍按目标 `acc` 返回结果。实现说明见[MathPlus 函数文档](./mathplus_functions.md)。
