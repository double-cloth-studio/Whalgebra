# 数学分析工具与格式化入口

以下示例在[计算器页面](../dist/Whalgebra.html)控制台运行，使用普通精度和代数形式。各分析工具提供同步方法，浏览器界面应优先使用 `WorkerTools` 的同名异步方法。异步方法返回 Promise，兑现后的结果结构与同步方法一致。

多项式、复根和统计分析的最后一个可选参数均接受 `{f, g}`。函数体为表达式字符串，只在本次调用中生效。界面自动传入已提交的定义，直接调用接口时应自行传入。统计接口的 `options` 还接受 `includeExportEquation`。数表直接复用前两个参数中的函数定义。

多项式系数、数表端点和统计样本按实部、虚部各自的舍入噪声归零。判定次数、比较范围和检查回归模型定义域时使用校正后的数值。例如二次项系数 `1/3*3-1` 按零处理，精确的 `1E-300` 仍保留二次项。实数输入中即使只有极小的精确非零虚部也会报错。

```javascript
const functions = {f: "[x]+1", g: "2*f([x])"};
const result = await WorkerTools.radicalFunctionAnalysis("g(-3)", "f(1)", functions);
console.log(result.numericalResults); // ["2[i]", "-2[i]"]
```

## 多项式：PowerFunctionTools

`powerFunctionAnalysis([a,b,c,d,e], functions)` 分析 `ax^4+bx^3+cx^2+dx+e`。固定传入 5 个实系数，低次多项式高位补零，前导零会自动降阶。支持零次至四次多项式，不是任意表达式的符号微积分接口。

```javascript
const analysis = PowerFunctionTools.powerFunctionAnalysis([0, 0, 1, 0, -1]);
console.log(analysis.roots);        // ["-1", "1"]
console.log(analysis.minimumPoint); // [["0", "-1"]]
console.log(analysis.range);        // ["-1", "+inf"]
```

| 字段 | 结构与含义 |
| --- | --- |
| `equation` | 格式化的多项式字符串 |
| `range` | 值域端点 `[left,right]` |
| `increasingInterval` / `decreasingInterval` | 递增 / 递减区间数组 |
| `maximumPoint` / `minimumPoint` | 极大 / 极小值点数组，每项为 `[x,y]` |
| `convexInterval` / `concaveInterval` | 按实现分别对应二阶导数小于 / 大于零的区间 |
| `inflectionPoint` | 拐点坐标数组 |
| `roots` | 实根与复根字符串数组，三、四次方程的根无法通过校验时为 `["error"]` |

区间、坐标、根均为显示字符串。无穷端点使用 `-inf`、`+inf`，不适用的区间或点使用 `[["null","null"]]`。重根按求根器约定合并，`roots` 不保存重数，也不统一承诺排序。

对常数多项式，`[0,0,0,0,0]` 返回 `roots: ["anyRealNumber"]`，非零常数如 `[0,0,0,0,1]` 返回 `roots: ["null"]`。这里的 `"null"` 是字符串。处理结果时先区分这两种情况和求根失败的 `["error"]`。

四次求根按判别式选择根的组合。理论上应非负的被开方数若因舍入出现微小负残差，会按运算噪声和相消项的尺度归零。接近零的正被开方数仍参与开方。

三、四次求根同时检查逐根回代残差与整组根按可能的重数重构出的系数。四次判别式用乘法计算平方，保留可追踪的精确分数。例如 `["1/3","-11/3",15,-27,18]` 表示 (x−3)³(x−2)/3，单根 2 和三重根 3 各列一次。

遇到重根判别不确定、三角解分母为零或根校验失败时，三、四次求根器会提高工作精度。初始精度为 36 位时，直接用最高精度（`MAX_GLOBAL_CALC_ACCURACY`，当前为 220 位）重算一次，跳过 72 位和 144 位。其他低于上限的初始精度仍逐轮倍增，最多升至上限。

升精时用本次的 f、g 重新求值原系数表达式，不修改全局配置。根在返回前舍入回输入精度。达到上限时，未合并重根的完整候选组可做一次牛顿校正，再按相同要求校验。

仍未通过校验时，该次求根发出一次控制台警告，结果页在对应位置显示错误。原方程求根失败仅将 `roots` 标为 `["error"]`。若四次函数的一阶导数求根失败，值域标为 `["error","error"]`，单调区间和极值点标为 `[["error","error"]]`。原方程的根与二阶导数相关的凹凸区间、拐点仍独立计算。

## 复根：RadicalFunctionTools

`radicalFunctionAnalysis(z,n,functions)` 求正整数次复根，返回 `z`、`n`、`formula`、`kRange`、`numericalResults`、`overflow`。

若次数保留了[原分数](./mathplus_functions.md#四则运算中的精确分数)，分子必须能被分母整除，且商必须为正。普通档下，`1/3*6` 可作为次数 `2`，`1+1/(3E32)` 则会报错，即使被开方数为零也一样。

```javascript
const roots = RadicalFunctionTools.radicalFunctionAnalysis(1, 2);
console.log(roots.numericalResults); // ["1", "-1"]
console.log(roots.kRange);           // ["0", "1"]
```

`formula` 是包含 `[k]` 和 `[toPolar]` 的极坐标通式。非零被开方数的序号范围为 `0…n-1`，数值根最多返回 20 项，超出时 `overflow: true`，其余根可按通式计算。被开方数为零时只返回一个零根，`kRange` 为 `["0","0"]`，不截断。

## 数表：FuncValueListTools

`valueList(f,g,start,step,end)` 生成两个函数在同一自变量序列上的值。接口按**起点、步长、终点**传参，[界面](./ui_and_interaction.md#分栏输入与计算)把步长放在最后。区间须为实数且 `start<=end`，步长须为正实数。按 `start+k*step` 取点，不为命中终点调整最后一步。

```javascript
const table = FuncValueListTools.valueList("[x]^2", "2[x]", -1, 0.5, 1);
console.log(table.varList); // ["-1", "-0.5", "0", "0.5", "1"]
console.log(table.f);       // ["1", "0.25", "0", "0.25", "1"]
console.log(table.g);       // ["-2", "-1", "0", "1", "2"]
```

返回 `{varList,f,g}`，三个数组按索引对齐。单点计算失败或函数为空时填入 `"error"`，不影响其他点。只需要 f 时可给 g 传空字符串，读取 `varList` 与 `f` 两列即可。若范围表达式调用了缺失的 g，范围求值会失败，整次调用报错。

最多生成 999 个采样点。超限时 `varList` 追加 `[print_content_omit]`，两个函数数组同位置追加 `[not_applicable]`。此时三列长度都是 1,000，最后一行仅作省略提示。

起点、步长、终点的表达式均可调用 `f` 和 `g`，与逐点求值共用已编译的函数体。函数体各编译至多一次。浏览器界面使用 `WorkerTools.valueList()` 分批采样，可在批次之间响应取消。

由于引擎保留了[精确分数](./mathplus_functions.md#四则运算中的精确分数)，`1-1/3*3` 恰为零，即使起点和终点相同也会报错。如果原始步长为正，但清理舍入噪声后为零（如普通档的 `1-1E-1000/3*3E1000`），只有起点和终点相同的单点区间可以返回一行。

循环同时检查累计位移和当前采样值。若采样点略低于或略高于终点，且偏差可由舍入噪声解释，计算器临时增加 8 位精度复核。确认命中时用终点值显示并计算最后一行。例如从 `0` 按 `1/3` 采样到 `1` 应有四行，`ln([x]-1)` 在最后一行返回 `"error"`。精确越界时不补点。

## 统计：StatisticsTools

`statisticsCalc(listA,listB,options)` 接收等长、非空的成对实数样本，不改写原数组。可选的 `options` 支持样本表达式调用的 `f`、`g` 和导出选项 `includeExportEquation`。返回统计量及七种回归模型，数值字段均为字符串。

```javascript
const stats = StatisticsTools.statisticsCalc([1, 2, 3], [2, 4, 6]);
console.log(stats.averageA); // "2"
console.log(stats.r);        // "1"，皮尔逊相关系数
console.log(stats.linear.R2); // "1"
console.log(stats.linear.regressionEquation); // "2[x]"
```

### 统计字段

| 字段 | 含义 |
| --- | --- |
| `n` | 样本数量 |
| `averageA/B`、`sumA/B`、`sum2A/B` | 均值、总和、平方和，A/B 分别对应两列 |
| `populationStandardDeviationA/B` | 总体标准差，sqrt(Σ(x−均值)²/n) |
| `sampleStandardDeviationA/B` | 样本标准差，sqrt(Σ(x−均值)²/(n−1)) |
| `maxA/B`、`minA/B` | 各列极值 |
| `dotAB`、`dotA2B` | Σxy、Σx²y |
| `totalCovariance`、`sampleCovariance` | 总体 / 样本协方差 |
| `r` | 皮尔逊相关系数 |

单样本的样本标准差、样本协方差以及不可计算的相关系数等使用 `"error"`。输入长度不符、为空或含非零虚部会抛错。

上述 `A/B` 表示字段分别以 `A`、`B` 结尾。

样本中的字符串会先按表达式求值，因此也可以传入 `"1/2"`、`"sqrt(2)"` 等实数表达式；语法或求值错误会抛出异常。

若相消后的残差可能影响判零，两列样本及其内部子表达式（包括 `f`、`g` 中的运算）均可单独复核一次。复核精度取当前位数的两倍与 `MAX_GLOBAL_CALC_ACCURACY` 的较小值。普通模式从 36 位升至 72 位，150 位升至 220 位。已达 220 位时，整条样本及其子表达式直接按当前噪声判断。

220 位下，落在舍入噪声范围内的残差按零处理。这可能使相消后真实存在的微小量被判为零，影响除法或回归模型的定义域。例如样本 `1E-1000/3*3E1000-1+1E-218` 按零处理，直接输入精确的 `1E-218` 则保留原值。

### 回归模型

| 键 | 方程 | 定义域要求 |
| --- | --- | --- |
| `linear` | y=a+bx | 实数样本 |
| `square` | y=a+bx+cx² | 足够样本和非奇异方程组 |
| `ln` | y=a+b·ln(x) | x 全部为正 |
| `exp` | y=a·e^(bx) | y 非零且同号，允许全负 |
| `abx` | y=a·b^x | y 非零且同号，允许全负 |
| `axb` | y=a·x^b | x 全正，y 非零且同号 |
| `reciprocal` | y=a+b/x | x 非零 |

各模型返回 `parameter`、`regressionEquation`、`R2` 和 `model`。定义域不满足、样本不足或方程组奇异时，`model` 保留模型名，`parameter` 保留参数个数，每个不可用的值用 `"error"` 占位。

`bestModel` 在格式化之前比较原始 y 尺度上的 R²。比较顺序为 `linear → square → ln → axb → exp → abx → reciprocal`，得分相等时保留先前模型。显示值相同的两个模型在舍入前仍可能有差别。全部模型的 R² 均不可计算时，`bestModel` 保留默认值 `linear`，使用前须检查对应的 `R2`。

底层最小二乘拟合对设计矩阵直接做 Householder QR 分解，再回代求系数；按各列原始尺度检查秩，减少不同次幂量级差造成的误判。线性模型至少需要 2 个样本，二次模型至少需要 3 个样本，且设计矩阵须满列秩。`parameter` 顺序与表中的 a、b、c 一致；指数、幂模型在线性化空间拟合后还原参数，R² 在原始 y 尺度计算。

线性和二次模型各拟合一次。拟合精度取计算精度加 12 位与 `MAX_GLOBAL_CALC_ACCURACY` 的较小值。普通模式用 48 位拟合，高精度模式用 220 位拟合。

两个模型都先减去首个 y。若所有 x 相对首个 x 的偏移量级都小于首个 x 的量级，则同时减去首个 x。随后按十进制幂缩放横坐标，避免缩放产生额外舍入。R² 在拟合坐标中计算，统计页展示换回原始 x 坐标的系数。所有 x 相同时设计矩阵秩不足。

`exp` 和 `abx` 共用一次对 ln|y| 的线性拟合，横坐标沿用上述平移条件。平移后，显示式和导出式都保留 `x−首个样本值`，原点使用完整精度。`parameter` 仍按原始 x 坐标给出系数，第一项为模型在 x=0 的值，第二项分别为指数增长率和底数。例如 x 从 10¹⁵ 开始、每增加 1 就使 y 从 1 起翻倍时，`abx` 导出 `2^([x]-1E+15)`，第一项参数为 2 的 −10¹⁵ 次方。

两种指数模型用导出式回代原始样本并核对 R²，未请求返回导出式时也执行此检查。通过后共用 `exp` 导出式的评分，避免舍入尾差改变排名。若回代结果为零、符号错误或评分与拟合不符，对应模型不可用。`exp`、`abx` 和 `axb` 还会检查从对数还原的非零系数。若系数下溢为零，模型返回 `"error"` 占位，无法参与排名或导出。

全零因变量也需要满足各模型的定义域及参数唯一性要求，不会无条件生成零系数。即使能够返回方程 `"0"`，因 y 的总离差为零，`R2` 仍为 `"error"`；例如 x 为 `[1,2,3]`、y 为 `[0,0,0]` 时，线性模型可返回零系数，而指数模型仍不适用。

```javascript
const sample = StatisticsTools.statisticsCalc([1, 2, 3], [2, 4, 6]);
const best = sample[sample.bestModel];
if (best.R2 !== 'error') {
    console.log(best.regressionEquation);
}
```

### 导出回归方程

`parameter` 和 `regressionEquation` 按当前显示精度舍入。继续求值时，在第三个参数中指定 `includeExportEquation: true`，取对应模型的 `exportEquation`。默认省略此字段。请求导出但模型无法求解时，该字段为 `"error"`。例如全零因变量可能得到 `R2: "error"` 和 `exportEquation: "0"`，因此应分别检查评分和方程。

统计结果页在请求统计量时已启用导出。点击导出按钮会将当前模型的 `exportEquation` 规范化并保存到所选的 f 或 g，替换原定义。方程不可用时显示失败并保留原函数。直接调用 `statisticsCalc` 只返回结果，不会改写界面中的函数。

线性和二次回归的显示、R² 和导出共用同一组拟合系数。导出时撤销缩放，为近似系数留出 12 位保护位。普通模式最多显示 12 位，近似系数通常导出 36 位。高精度模式最多显示 100 位，近似系数通常导出 208 位。开关导出选项不影响统计页的显示或模型比较。

精确系数保留当前计算精度。若首个 y 比拟合所得的局部截距大至少 12 个数量级，加回首个 y 后的截距也按当前计算精度导出，以保留 `1E215+1` 中的个位。若拟合时平移了横坐标，导出式保留 `x−首个样本值`，避免代入时大数相消。

导出时依据数值携带的舍入噪声清理近似系数的尾差。例如分数样本拟合得到的斜率可从 `1.999…` 还原为 `2`，可分辨的真实小数仍会保留。一般指数模型的底数接近 1 时，使用等价的 `exp` 表达式保留增长率。所有导出式都接受原始 x 值。

```javascript
const fit = await WorkerTools.statisticsCalc(
    [10000000, 10000001, 10000002], [1, 4, 9], {includeExportEquation: true}
);
const table = await WorkerTools.valueList(fit.square.exportEquation, "", 10000000, 1, 10000002);
console.log(table.f); // ["1", "4", "9"]
```

## CalcTools.exec：同步格式化计算

`CalcTools.exec(expr, options)` 默认执行计算并返回 `{ result, expr }`。可选的 `calcAcc`、`outputAcc` 和 `printMode` 默认读取当前 `CalcConfig`，只对本次调用生效。`outputAcc >= 1` 指定输出有效位数，`0 < outputAcc < 1` 指定比例，`outputAcc <= 0` 沿用计算精度。`printMode` 可选 `algebra` 或 `polar`，`calcMode` 可选 `calc` 或 `syntaxCheck`。`f`、`g` 用于传入自定义函数体。

```javascript
const r = CalcTools.exec("1/3", { calcAcc: 60, outputAcc: 8 });
console.log(r.result); // "0.33333333"

const mid = CalcTools.exec("1/3", { calcAcc: 30, outputMode: 'mid' });
const value = new ComplexNumber(mid.result, { noiseMag: mid.noiseMag });
console.log(value.toString({ acc: 8 })); // "0.33333333"
```

`outputMode: 'output'` 返回经过 `Public.idealizationToString` 归整的字符串。`'mid'` 的 `result` 由实部和虚部的 `[power,bigintMantissa,acc]` 元组组成，支持结构化克隆。响应还包含两分量的 `noiseMag` 数组，可按上例恢复噪声状态。详见[数值构造器](./math_engine_and_constructors.md#噪声状态与对象传递)。

`calcMode: 'syntaxCheck'` 对字符串只检查词法、语法并返回零占位，不执行变量代入、函数体求值或数学定义域检查；不能用来确认表达式一定能算出数值。直接传入非字符串数值时仍返回该数值。
