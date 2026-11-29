# 测试手册

测试分为 Node 回归、浏览器计算控制台与人工界面检查。需要 Node.js 20+，命令在项目根目录运行。

## 运行与覆盖

```powershell
npm test
# 只运行某个 Node 测试文件
node --test test/node/browser_suites.test.js
```

`npm test` 覆盖工具链、服务器、路径边界、表达式编译结构，并复用浏览器测试逻辑执行所有 `includeInAll: true` 的 JSON 测试集。可由共用执行器描述的数值回归统一维护在 `test/cases/`；日志捕获等专项检查另放在 `test/node/`。计算核心从 **`dist/Whalgebra.html`** 抽取，在 Node vm 中运行；`WorkerTools` 被同步替身代替，**不覆盖真实 Worker、DOM 或界面交互**。仅修改 `src/` 不会改变这批计算测试的输入。

覆盖范围包括：

- `cases/test_mathplus_functions.json`：数值构造、除法舍入、指数边界、噪声传播、`mid` 响应恢复、有理幂、复数整数幂与倒数、取模、大角度三角函数、双曲及反双曲函数、编译复用、函数体缓存和极端量级复数模长。
- `cases/test_power_function.json`：近重根、近似对称四次多项式、量级悬殊的三四次方程、回代与韦达乘积、实例精度以及只读配置下的自适应重算。
- `cases/test_statistics.json`：全零因变量时的回归定义域、样本数量和参数唯一性。
- `expression_compile.test.js`：只检查规范化文本、逆波兰指令、语法错误以及深层嵌套；数值求值断言由 JSON 用例执行。
- `power_function.test.js`：捕获求根校验的警告，检查逐根残差或整组系数校验失败时的升精路径、上限警告及全局配置不变性。
- `reverse_build.test.js`、`svg_compressor.test.js`、`server.test.js`：有效资源拆分、SVG 输出、目录清理边界和本地服务 API 约束。

实时预览的请求作废、子屏幕提交的重复执行与取消、浮层关闭顺序等界面行为仍需浏览器人工检查，详见[界面与交互](../docs/ui_and_interaction.md#修改后的人工检查)。

通过本地服务器打开 `dist/Whalgebra.html` 后，可在新加载的页面控制台执行以下命令。各项应通过。生命周期用例覆盖数表软取消后继续计算、取消探测超时后向新 Worker 派发任务、并发等待同一次重启及配置同步。虚拟列表用例覆盖恢复期间采用最新定位请求、`nearest` 保持已可见行的位置、重测失败后继续滚动及压缩滚动的负占位。注入重测失败时，控制台会出现预期的错误日志。

```js
const {runLifecycleRegressions} = await import('../test/browser/lifecycle_regression.js');
console.table(await runLifecycleRegressions());
```

真实浏览器测试：运行 `npm start`，从工作台进入 `test/web/index.html`。控制台通过 iframe 加载发行版并使用真实 Worker，可单独运行测试集、定位失败用例及运行性能基准。UI 改动仍需人工检查受影响流程。

```text
test/
├── browser/lifecycle_regression.js # Worker 与虚拟列表回归
├── browser/test_logic.js  # JSON 用例执行与性能基准
├── browser/case_steps.js  # 底层数值 JSON 步骤的共用执行器
├── cases/                # 测试清单和数据
├── node/                 # node:test 测试及 vm 辅助逻辑
└── web/index.html        # 浏览器测试控制台
```

## 测试集清单

唯一清单为 `cases/test_suites.json`，不要在 UI 或执行器中复制列表。

| ID | 内容 | case 文件 | 参与全部运行 |
| --- | --- | --- | --- |
| 1 | 表达式综合分支 | `test_mathplus_calc_complex_cases.json` | 是 |
| 2 | 表达式正确分支 | `test_mathplus_calc_normal_cases.json` | 是 |
| 3 | 表达式错误分支 | `test_mathplus_calc_error_cases.json` | 是 |
| 4 | MathPlus 静态函数 | `test_mathplus_functions.json` | 是 |
| 5 | 多项式分析 | `test_power_function.json` | 是 |
| 6 | 复根分析 | `test_radical_function.json` | 是 |
| 7 | 函数数表 | `test_func_value_list.json` | 是 |
| 8 | 统计回归 | `test_statistics.json` | 是 |
| 9 | 性能基准 | `null` | 否 |

清单条目包括 `id`、`title`、`file`、`description`、`includeInAll`；编号保持连续，文件位于 `cases/`。性能基准直接由 `runPerformanceBenchmark()` 定义，没有 JSON case 文件，不参与全量回归。

## 配置与文件格式

运行前采用核心默认配置 `220 / 0.9 / algebra`，结束后恢复原配置。覆盖优先级为：

```text
默认值 < 清单中的测试集配置 < case 文件级配置 < 单条 case 配置
```

case 文件可直接是数组；需要统一配置时，用对象包裹。推荐使用嵌套 `calcConfig`：

```json
{
  "calcConfig": {
    "globalCalcAccuracy": 120,
    "outputAccuracy": 16,
    "globalPrintMode": "algebra"
  },
  "cases": [
    {
      "description": ["[normal] 整数乘方"],
      "coeffs": ["2^3+1"],
      "expected": { "result": "9", "expr": "2^3+1" }
    }
  ]
}
```

`description[0]` 用于日志定位，应说明覆盖点。配置也兼容 `config` 以及旧字段 `calcAcc`、`outputAcc`、`printMode`。**MathPlus 函数测试的单条 case 只读取嵌套配置**，不要在顶层用旧字段覆盖精度；其他计算分支支持单条顶层配置。

## 表达式用例（1–3）

`test_mathplus_calc_normal_cases.json` 覆盖不同计算精度下的表达式求值，包括微小复数分量、零与极端量级输入、双曲及反双曲函数的级数分支和边界。微小分量通过 `re(...)` 或 `im(...)` 单独取出后断言，避免被复数的显示规则省略。

`coeffs` 按顺序传给 `WorkerTools.exec` 的表达式与选项：

| 索引 | 含义 | 缺省值 |
| --- | --- | --- |
| 0 | 表达式 | 必填 |
| 1 | `calcAcc` | 当前计算精度 |
| 2 | `outputAcc` | 当前输出精度 |
| 3 | `calcMode` | `calc` |
| 4 | `outputMode` | `output` |
| 5 / 6 | 自定义函数 f / g | 未定义 |

```json
{
  "description": ["[normal] 自定义函数求值"],
  "coeffs": ["f(3)", 60, 8, "calc", "output", "[x]^2+1"],
  "expected": { "result": "10", "expr": "f(3)" }
}
```

`expected.expr` 必须对应实际规范化表达式，不一定等于原始输入。显示模式通过 `calcConfig.globalPrintMode` 设置。错误用例的 `expected` 使用错误对象：

```json
{
  "description": ["[error] 空表达式"],
  "coeffs": [""],
  "expected": { "error": "[MathPlus] syntax error: Input is empty." }
}
```

`[parser-regression]` 用例覆盖 36 / 220 位精度下的绝对值前括号补全、隐式乘法分母、前中后缀运算优先级、右结合幂、嵌套二元函数、函数调用和语法检查；`[parser-regression:error]` 覆盖参数、逗号、空括号和非法词元的错误信息。

### 隐式乘法分母回归

`[implicit-denominator]` 覆盖 36 / 220 位精度、连续正负号、右结合幂、显式乘除、函数参数边界，以及完整和缺失闭合符号的嵌套绝对值；`[implicit-denominator:error]` 检查参数不完整时的报错。

例如 `1/2abs-2` 和 `1/2|-2|` 得到 `0.25`，`1/2abs2^-2` 和 `1/2(2)^-2` 得到 `2`。规范化回显必须能够重新计算，分母不能在负指数或绝对值结束前提前闭合。

用例中的 `referenceExpr` 使用显式乘法与括号独立核对数学期望，并检查回显可重新计算、语法检查与计算模式的规范化表达式相同。`expression_compile.test.js` 另行断言原输入与回显的完整逆波兰指令一致。

`[scope-denominator]` 用例覆盖多个同级括号、逗号参数边界、嵌套隐式乘法分母、缺失括号与绝对值的补全，以及实数和复数输入。`1/2(1/3[x])` 应回显为 `1/(2[cdot](1/(3[cdot][x])))`；`(1/2[x])(3[x])` 的回显重新计算须与原输入一致。对应错误用例使用 `[scope-denominator:error]`。Node 专项还检查一万层嵌套分母完整与缺失闭合符号时均可编译。

`[custom-compile-cache]` 覆盖字符串函数体的重复与交叉调用。函数测试集的 `[compiled-value]` 步骤用例检查跨次求值只编译一次最近两份字符串函数体、切换变量与精度、修改函数绑定，以及缓存后仍能拒绝未定义函数和循环调用。

## MathPlus 静态函数用例（4）

执行 `MathPlus[c.function](...args)`，再按当前配置序列化结果。

```json
{
  "description": ["[sqrt] 负实数的平方根，以极坐标显示"],
  "function": "sqrt",
  "args": ["-1"],
  "calcConfig": { "globalPrintMode": "polar", "outputAccuracy": 8 },
  "expected": "1[toPolar]1.5707963"
}
```

参数可用 `{"expr":"1+[i]"}` 表示先计算表达式，或 `{"constant":"pi"}` 表示从常数表构造参数。`expected` 为序列化值，错误分支仍使用 `{"error":"..."}`。

`[cbrt-complex]` 覆盖复数立方根在 36 / 220 位精度下的四象限、正负虚轴、负实轴两侧、原生初值下溢的微小虚部以及极端量级。静态函数期望值由 mpmath 1.3.0 在 2400 位精度下独立计算；表达式用例单独提取、放大虚部，防止显示规则掩盖误差。步骤用例检查冻结输入不变、输入精度沿用、配置只读、两分量噪声传播、±1500000 指数缩放，以及正常收敛不调用通用 `pow/ln/exp/arg/sin/cos`。

### 底层数值步骤用例

需要检查实例精度、尾数、噪声、引用复用等内部状态时，在对应 JSON 测试集中使用 `steps`，使浏览器控制台和 `npm test` 共用同一断言。每条用例按顺序执行步骤，至少包含一个断言；临时方法监听和只读配置会在结束或异常后恢复。

```json
{
  "description": ["[big-number] 元组构造归一化尾数"],
  "calcConfig": { "globalCalcAccuracy": 3 },
  "steps": [
    { "let": "value", "value": { "$new": "BigNumber", "args": [[-2, 1200]] } },
    { "actual": { "$ref": "value.mantissa" }, "expected": { "$bigint": "12" } },
    { "actual": { "$ref": "value.power" }, "expected": 0 },
    { "actual": { "$ref": "value.noiseMag" }, "expected": { "$number": "-Infinity" } }
  ]
}
```

- `let` 保存步骤值，后续通过 `$ref` 和点路径读取；路径首项也可使用计算核心导出的类名，例如 `MathPlus`、`CalcConfig`。
- `$new` 构造实例，`$call` 调用方法，参数统一使用 `args`，支持嵌套描述；`$get: {value, path}` 读取嵌套调用结果。
- `$bigint`、`$number` 表示 JSON 无法直接保存的 bigint 和非有限数值；普通数组和对象按结构递归解析。
- `$map: {items, as, value}` 逐项读取或计算数组；`$clone` 模拟 Worker 的结构化克隆；`$freeze` 冻结输入及其分量以检查不变性。
- `$spy` 监听方法，返回包含 `args`、`result` 的调用记录；`$sequence` 按次序定义回调的 `steps`、`result` 或 `error`，用于重算异常路径。
- 断言使用 `actual`、`expected`，默认深度比较；`compare` 可用 `same`（引用相同）、`notEqual`、`gte`、`lte`、`throws`。`throws` 的字符串期望匹配错误消息片段，异常引用期望检查同一个错误实例。
- `readonlyConfig: true` 在单条用例执行期间保护 `CalcConfig` 的自身可写数据属性，拒绝修改全局精度与输出配置。

## 分析工具用例（5–8）

普通工具用例统一使用 `{description,coeffs,expected}`，其中 `expected` 按对应工具的实际返回对象填写；不要只写准备断言的局部字段。需要验证内部状态或输入不变性时，可使用上述 `steps` 格式。

| 测试集 | coeffs 示例 | 调用 |
| --- | --- | --- |
| 多项式 | `[0,0,1,0,-1]` | `WorkerTools.powerFunctionAnalysis(c.coeffs)` |
| 复根 | `[1,2]` | `WorkerTools.radicalFunctionAnalysis(...c.coeffs)` |
| 数表 | `["[x]^2","2[x]",-1,0.5,1]` | `WorkerTools.valueList(...c.coeffs)` |
| 统计 | `[[1,2,3],[2,4,6]]` | `WorkerTools.statisticsCalc(...c.coeffs)` |

数值结果通常是字符串，也可能包含 `error`、`null` 等业务哨兵。字段和边界说明见[分析工具文档](../docs/advanced_analysis_tools.md)。

统计用例包含不同 x 量级下的精确线性关系、线性 R² 为零的二次曲线，以及负科学记数法系数的回归方程。检查回归结果时，同时核对模型字段、参数顺序和 `bestModel`。

## 维护步骤

1. 在 `test/cases/` 的现有 JSON 文件中添加数值用例；新增测试集时更新唯一清单。执行器无法表达的日志或宿主行为另用 Node 专项测试覆盖。
2. 核对 JSON 可解析、精度配置和规范化表达式，避免只为使测试通过而改期望值。
3. 同步计算核心的 `dist` 与 `src` 后运行 `npm test`。
4. Worker 生命周期或界面改动另在浏览器验证；性能变化单独运行基准，不把不同机器的耗时当作固定断言。
