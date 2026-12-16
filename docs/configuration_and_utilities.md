# 配置、词元与公共工具

实现位于 `src/js/shared_code_and_configuration.js`，先于计算核心加载。

## CalcConfig

| 配置 | 核心默认值 | 含义 |
| --- | --- | --- |
| `globalCalcAccuracy` | `220` | 计算有效位数，允许 1–220 的整数 |
| `outputAccuracy` | `0.9` | 输出精度策略 |
| `globalPrintMode` | `'algebra'` | `'algebra'` 或 `'polar'` |

`outputAccuracy` 大于或等于 1 时须为整数，且不能超过全局计算精度。介于 0 和 1 之间时按数值对象精度的比例输出，小于或等于 0 时沿用该对象的精度。

### 精度设置的作用范围

| 位置 | 计算与输出精度 | 何时生效 |
| --- | --- | --- |
| 计算器设置面板 | 普通档 `36 / 12`、高精度档 `220 / 100` | 页面加载时应用保存的档位。表达式实时预览始终用普通档 |
| `CalcConfig.setAccuracy(calcAcc, outputAcc)` | 同时校验两项，省略第二项时输出位数等于计算位数 | 修改当前主线程的默认值，异步同步到 Worker，不改写页面保存的档位 |
| `WorkerTools.exec`、`CalcTools.exec` | `calcAcc` 和 `outputAcc` 可独立指定，缺省项沿用对应执行环境的默认值 | 仅本次调用。绝对输出位数若超过计算位数，按计算位数输出 |
| `MathPlus.calc`、`MathPlus.evalRPN` | 用 `acc` 指定计算位数，返回的数值对象可另用 `toString({ acc })` 设置显示位数 | 仅本次求值或格式化 |
| [测试执行器](../test/README.md#配置与文件格式) | 起始配置为 `220 / 0.9 / algebra`，再应用清单、文件及单条用例配置 | 运行结束恢复原配置 |

例如把 `1/7` 的计算精度固定为 6 位，输出比例 `0.5` 取 3 位。显式指定 `0` 则保留这次计算的全部 6 位。

```javascript
console.log(CalcTools.exec("1/7", { calcAcc: 6, outputAcc: 0.5 }).result); // "0.143"
console.log(CalcTools.exec("1/7", { calcAcc: 6, outputAcc: 0 }).result);   // "0.142857"
```

`CalcConfig.setAccuracy` 任一参数无效时，原配置保持不变。单独调低 `globalCalcAccuracy` 会将现有的绝对输出位数收紧至新上限。并发请求与重启时的配置选择见 [Worker 配置生效时机](./architecture_and_worker.md#配置生效时机)。

### 当前边界

| 常量 | 值 | 用途 |
| --- | --- | --- |
| `MAX_GLOBAL_CALC_ACCURACY` | `220` | 全局精度上限 |
| `MAX_INPUT_STRING_LENGTH` | `120459` | 数值输入字符串长度限制 |
| `MAX_TO_STRING_LENGTH` | `120459` | 数值展开字符串长度限制 |
| `MIN_INPUT_EXPONENT` / `MAX_INPUT_EXPONENT` | `-2026` / `2022` | 字符串输入的下溢数量级与归一化指数上限 |
| `TO_STRING_AUTOMATIC_SWITCH_LENGTH` | `10` | 自动科学记数显示阈值 |
| `RADICAL_FUNCTION_MAX_SHOW_RESULTS` | `20` | 复根数值解展示上限 |
| `VALUE_LIST_MAX_SHOW_RESULTS` | `999` | 数表采样行数上限，不含省略标记 |

字符串舍入后数量级低于 `MIN_INPUT_EXPONENT` 时归零，归一化指数高于 `MAX_INPUT_EXPONENT` 时溢出。这与内部安全整数指数范围是不同约束，不能作为所有中间结果的统一范围。

### 内置常数

`CalcConfig.constants` 惰性解析并缓存常数，如 `pi`、`e`、`ln_10`、`ln_1_2`。常数通常以 `[power, bigintMantissa, acc]` 元组提供，**不是十进制字符串**；没有 `ln2`、`ln10` 这两个键。

```javascript
const pi = new BigNumber(CalcConfig.constants.pi);
console.log(pi.toString({ acc: 10 })); // "3.141592654"
```

常数表也含算法辅助数据；完整键名和数据结构以源码为准。缓存属性在首次解析后不可重新赋值，但内部元组和对象未深度冻结，业务代码应按只读约定使用。

`pi`、`e`、`ln_10`、`ln_1_2` 和周期归约用的 `invTwoPi` 均保存 440 位有效数字，为保护位运算和嵌套调用提供余量。这不改变全局计算精度上限 220 位。`_rawConstants` 中的尾数是十六进制字符串，读取 `constants` 时才转换为 `bigint`；Lanczos 系数集则使用含 `acc`、`g`、`p` 的对象，详见[阶乘实现](./mathplus_functions.md#阶乘伽马与取整)。

## TokenConfig 与 Public.getTokenInfo

`TokenConfig` 维护词元集合、参数个数、前/中/后缀位置和结合性。常数为 `[pi]`、`[e]`、`[i]`、`[x]`；伽马函数的表达式词元为 `[gamma]`。`A`、`N`、`&` 是解析器内部词元，不能直接作为用户输入。

键盘分发根据物理字母键构造 `[字母]`，再从 `TokenConfig.codeNumbers` 检查是否为有效词元。当前的单字母快捷键对应 `[e]`、`[i]`、`[x]`，详见[键盘行为](./ui_and_interaction.md#键盘行为)。

优先级数字越小越高，按当前实现排列：

| priority | 词元 |
| --- | --- |
| 0 | 前缀函数及内部绝对值 `A` |
| 1 | `!`、`[degree]` |
| 2 | `^` |
| 3 | 一元负号 `N` |
| 4 | 隐式乘法 `&` |
| 5 | 科学记数 `E`、极坐标 `[toPolar]` |
| 6 | `*`、`/`、`mod` |
| 7 | `+`、`-` |

一元前缀运算与 `^` 为右结合。不要用普通乘法优先级推断隐式乘法行为。

```javascript
const info = Public.getTokenInfo("sin");
console.log(info.parameters);    // 1
console.log(info.funcPlace);     // "front"
console.log(info.priority);      // 0
console.log(info.associativity); // "right"
console.log(info.needKh);        // true
```

固定词元元信息缓存并冻结，调用方应只读访问。

运算词元按位置和参数个数分组，在 `TokenConfig` 的 `_binaryPrefix`、`_infix`、`_unaryPrefix` 或 `_postfix` 中声明。默认用去掉方括号的词元名调用 `MathPlus`，可用 `method` 指定其他方法名。`custom` 表示调用时需要传入自定义函数的上下文。编译后的运算指令仍只包含 `token`、`method` 和 `parameters`。

求值时，`checkLeft: true` 先复核二元运算的左参数，`check` 指定一元参数或二元右参数的复核规则。省略相应配置时保留原始操作数。新增运算可直接复用 `MathPlus._operandChecks` 中的规则。

| `check` | 处理方式 |
| --- | --- |
| `zero` | 去噪可能改变分量的零值判断时，升精复算该参数 |
| `pole` | 额外检查负实轴上的整数极点 |
| `divisor` | 复核并清理表达式中 `/` 和 `mod` 的除数，直接调用 `MathPlus.divide` 或 `MathPlus.mod` 时不受影响 |
| `exponent` | 仅在指数为非实数或复核后的底数按噪声判零时复核指数 |

达到计算精度上限且启用复核时，二元词元通过 `fallback` 选择 `MathPlus._operandFallbacks` 中的规则。加法用 `sum`，减法用 `difference`。若相消残差与精确小量合并后仍会被去噪，两者都保留精确项，减法的右项取反。显式乘法和隐式乘法共用 `propagate`，只传递已有候选值。省略 `fallback` 的运算不生成或传递候选值。规则随词元配置生效，给方法换别名不会改变结果。详见[操作数复核与精度上限](./math_engine_and_constructors.md#操作数复核与精度上限)。

## 常用 Public 方法

| 方法 | 用途 |
| --- | --- |
| `typeOf(value)` | 返回小写类型名，如 `array`、`bignumber`、`complexnumber` |
| `tokenizer(str, options)` | 分词；默认 `baseNumberMode: 'separate'`、`strictMode: true` |
| `cleanNoise(value)` | 传入 `BigNumber` 或 `ComplexNumber`，只按分量自身噪声清理残差，保留输入类型 |
| `zeroCorrect(x, ...refs)` | 按噪声、分量和可选参考尺度归零，返回复数对象 |
| `realInputCorrect(x)` | 实数输入校验前只清理虚部自身噪声，不按实部尺度省略虚部 |
| `integerCorrect(x)` | 偏差可由舍入噪声解释时将近似实整数修正为整数。带有原分数时保留原值 |
| `idealizationToString(x, options)` | 按输出精度归整并格式化，分析工具和显示层使用 |
| `funcToString(list, mode, asX)` | 按模型及系数顺序生成表达式；`abxFunc` 用 `*` 连接科学记数系数与幂项，例如 `-1.5E-12*2^[x]`。非法模式抛错 |

误差归整用于处理有限精度残差，不代表任意小数都应归零。调用时保留数值对象的精度与噪声信息，避免先转原生 Number 再转换回来。

### 判零与输出归整

`zeroCorrect` 不传参考值时，先按各分量的 `noiseMag` 清理底噪，再省略相对另一分量不可见的小量；精确的纯实小量仍会保留。传入参考值时，只有分量相对参考尺度足够小，且自身噪声足以解释时才归零，参考值的数量级本身不构成舍入误差证据。

```javascript
const tiny = new BigNumber("1E-100", { acc: 36 });
console.log(Public.zeroCorrect(tiny).toString());    // "1E-100"
console.log(Public.zeroCorrect(tiny, 1).toString()); // "1E-100"
```

统计样本、多项式系数和数表端点用 `cleanNoise` 分别清理实部与虚部。复根次数和数表步长先用 `realInputCorrect` 清理虚部，再分别检查正整数或正步长。精确的非零虚部即使远小于实部，也会被识别为复数。

显示时可以省略微小分量。判断输入是否真的为实数时，应检查数值对象或单独提取虚部。

```javascript
const options = { calcAcc: 36, outputAcc: 12, printMode: "algebra" };
console.log(CalcTools.exec("1+1E-300*[i]", options).result);     // "1"
console.log(CalcTools.exec("im(1+1E-300*[i])", options).result); // "1E-300"
```

`idealizationToString` 接受单值或数组，数组逐项格式化并保留 `"error"`。其比例输出精度以每个数值对象的 `acc` 为基数，向下取整且至少为 1 位，绝对输出位数也不超过对象精度。精确小量、累计噪声与元组转换的区别见[数值构造器](./math_engine_and_constructors.md)。
