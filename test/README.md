# 测试手册

测试分为 Node 回归、浏览器计算控制台与人工界面检查。需要 Node.js 20+，命令在项目根目录运行。

## 运行与覆盖

| 要验证的内容 | 在项目根目录执行 |
| --- | --- |
| 全部 Node 回归、计算用例与发行版比对 | `npm test` |
| 单文件和 Pages 源码一致性 | `npm run test:dist` |
| 文档链接、标题锚点、工作台资源与表单端点 | `node --test test/node/project_files.test.js` |
| 清单中的全量计算用例、方法别名下的候选值规则 | `node --test test/node/browser_suites.test.js` |
| 用例格式、配置恢复和执行器行为 | `node --test test/node/test_runner.test.js` |
| Worker 接收计算请求与更新配置的顺序 | `node --test test/node/worker_exec.test.js` |
| 数表虚拟滚动压缩、定位和高度守恒 | `node --test test/node/virtual_scroll.test.js` |
| 解析、角度、求根和统计的专项检查 | `node --test test/node/expression_compile.test.js test/node/trigonometry.test.js test/node/power_function.test.js test/node/statistics.test.js` |
| 服务、工具界面与文件生成 | `node --test test/node/server.test.js test/node/tool_ui.test.js test/node/reverse_build.test.js test/node/svg_compressor.test.js` |
| 服务启动和字体传输 | `npm run benchmark` |

`npm test` 会进入 `test/node/` 并运行 `node --test`，由 Node 自动发现 `*.test.js`，Windows 和 Linux 使用同一条命令。已加入全量运行的 JSON 用例由浏览器执行器在 Node 中执行。计算核心从 `dist/Whalgebra.html` 抽取，在 Node vm 中运行，`WorkerTools` 默认使用同步替身。真实 Worker、DOM 和界面交互在浏览器中验证。

如果 Windows 下的逆向构建、服务器和 SVG 专项同时报 `EPERM: operation not permitted, symlink`，先检查运行环境是否允许在测试临时目录创建目录联接（`junction`）。这些用例需要真实的路径别名来验证目录边界和回滚。确认权限后重新运行 `npm test`，不要跳过这些检查。

### 各专项检查的范围

| 编号 | 用例文件 | 主要覆盖范围 |
| --- | --- | --- |
| 1–3 | 表达式的[综合](./cases/test_mathplus_calc_complex_cases.json)、[正确](./cases/test_mathplus_calc_normal_cases.json)和[错误](./cases/test_mathplus_calc_error_cases.json)分支 | 解析、规范化回显、数值结果、`mid` 恢复和错误消息 |
| 4 | [MathPlus](./cases/test_mathplus_functions.json) | 数值构造、精确分数、舍入噪声、复数半整数幂、取模除数、反函数选支、编译复用及精度上限处的候选值 |
| 5 | [多项式](./cases/test_power_function.json) | 近重根、近似对称四次多项式、系数量级悬殊的三四次方程、回代与韦达乘积、只读配置下的升精重算 |
| 6 | [复根](./cases/test_radical_function.json) | 正整数次数、精确分数、零根和展示上限 |
| 7 | [数表](./cases/test_func_value_list.json) | 范围表达式中的自定义函数、端点复核、零步长和单点采样 |
| 8 | [统计](./cases/test_statistics.json) | 样本复核的 220 位上限、全零因变量、参数唯一性、七种模型的[导出方程](../docs/advanced_analysis_tools.md#导出回归方程)回代、大偏移指数回归的原点和评分 |

以下 [Node 专项](./node/)补充验证执行环境、算法路径和文件行为。

- `browser_suites.test.js` 另在独立环境中替换二元运算的方法名，复用 `[operand:fallback]` 步骤，检查规则是否仍由词元配置决定。
- `statistics.test.js` 检查普通档的 48 位拟合、高精度档的 220 位上限及自定义精度 208 位和 209 位的边界，确保显示与导出共用一次线性拟合和一次二次拟合。
- `expression_compile.test.js` 检查冻结的词元配置、复核与候选值规则注册、规范化文本、逆波兰指令、语法错误以及深层嵌套。数值求值断言由 JSON 用例执行。
- `trigonometry.test.js` 捕获大角度归约的精度警告，检查不同目标精度、输入噪声和超限异常。正弦与余弦的数值期望保留在 MathPlus 用例中。
- `power_function.test.js` 捕获求根校验的警告，检查逐根残差或整组系数校验失败时的升精路径、上限警告及全局配置不变性。
- `reverse_build.test.js` 和 `svg_compressor.test.js` 直接运行 CLI 并检查路径、冲突、发布、失败回滚及生成内容。
- `server.test.js` 启动独立 HTTP 服务，检查本机与局域网、同源及路径限制、字体验证缓存、工具并发和 SVG 发布预览。
- `distribution.test.js` 在系统临时目录重新生成部署文件并逐一比对。 `project_files.test.js` 验证外围页面引用、表单 API 与文档相对链接和标题锚点。
- `tool_ui.test.js` 使用轻量 DOM 替身检查请求超时、失败重连、重复提交、覆盖确认、设置保存与恢复和批量日志滚动。
- [虚拟滚动专项](./node/virtual_scroll.test.js)在 vm 中运行发行版的 `PrintManager.printListRenderer`。用 20 px 固定行高和 100 px 视口检查 12,000,000 px 压缩阈值、200 万行数表的跳转与三列内容、窗口大小、负边距、近底部缓冲行裁剪和平滑滚动中断。帧时钟和 DOM 由 Node 模拟，真实样式对高度的影响见[浏览器巡检](#虚拟滚动压缩巡检)。
- `test_runner.test.js` 覆盖清单读取失败后的重试、无效用例、配置恢复、同一计算核心的并发运行限制及步骤断言。
- `worker_exec.test.js` 在独立的 vm 中运行发行版生成的 Worker 脚本，用微任务保证配置更新先于计算计时器执行。它与浏览器生命周期回归共用 [Worker 并发用例](./cases/test_worker_exec.json)，检查当前任务、后续任务和单次显式选项的计算精度、输出精度与复数显示模式。

实时预览的请求作废、子屏幕提交的重复执行与取消、浮层关闭顺序等界面行为仍需浏览器人工检查，详见[界面与交互](../docs/ui_and_interaction.md#修改后的人工检查)。

## 浏览器测试控制台

运行 `npm start`，从工作台进入 `/test/web/`，等待“计算核心已连接”。点击“运行全部测试集”会按[清单](./cases/test_suites.json)运行第 1–8 组。第 9 组性能基准和[独立浏览器回归](#独立浏览器回归)需分别运行。

控制台通过 iframe 加载 `dist/Whalgebra.html`。表达式与分析接口通过真实 Worker 调用，MathPlus 静态方法和 `steps` 用例直接在 iframe 的计算核心上同步执行。要检查 Pages 的资源加载，请再单独打开 `/src/`。

清单或用例读取超时为 15 秒。清单失败后可点击“重新加载测试清单”。同一页面首次成功后缓存清单，修改清单需刷新页面。查看较大的日志对象时，可逐层展开，聚焦展开按钮后按 `Enter` 或空格也可操作。

测试控制台逐条检查取消，按约 8 ms 的时间预算在用例之间让出事件循环。取消会等待正在执行的 Worker 任务完成取消与必要的恢复，之后才允许重跑。单次运行日志完整保留，开始新一轮时若已有超过 4,000 个日志节点，只清理上一轮之前的记录，并显示提示。

### 定位失败用例

1. 记录测试集编号、`Case` 序号和 `description[0]`。按清单找到对应的 JSON 文件。序号从 1 开始，在文件的数组或 `cases` 数组中定位。
2. 在控制台单独运行该组，展开 `[Failed]` 日志，对照 `Input`、`Expected` 和 `Actual`。步骤用例查看 `Actual.checks` 中第一项 `pass: false` 的断言。
3. 第 1、2 组的 `MidResultCheck` 失败时，检查 `mid` 返回的元组、`noiseMag` 和显示配置。提供 `referenceExpr` 时，`ReferenceCheck` 还核对独立表达式、回显再计算以及语法检查的占位值和规范化文本。
4. 同一输入在 Node 通过、浏览器失败时，先核对页面加载的版本与精度选项，再根据问题运行下方的 Worker 或输入脚本。新增数值断言仍放在 `test/cases/`。

### 工作台交互检查

建议使用桌面与手机宽度各检查一次。

1. 运行全部、取消后重跑单集、展开一个结果对象、关闭自动滚动再清空日志。观察状态、焦点和按钮是否恢复。用同一浏览器和地址重新打开，确认自动滚动仍关闭，新日志不会拉回末尾。此设置保存在 `localStorage`，日志不会跨页面保存。
2. 模拟清单或工具探活请求失败，恢复后用页面按钮重试。使用 `--lan` 时应保留测试控制台，两个写入工具入口禁用。
3. 逆向构建指向临时专用子目录，取消默认勾选的「直接覆盖已有目录」。重新打开确认路径和选项保留，先生成再取消覆盖，确认原文件仍在。仅对该子目录确认重试。SVG 使用独立输入、CSS 与 SVG 目录，检查重开后路径与逆向构建互不影响，再分别检查空输入、混合成功和全部失败。
4. 性能比较见[基准条件](../docs/toolchain_and_testing.md#性能记录)。浏览器的第 9 组独立测量 Pow 与 Fact，各执行 111 次，不纳入全量通过率。

## 独立浏览器回归

通过 `npm start` 提供的地址打开 `/dist/Whalgebra.html` 或 `/src/`，在**计算器页面**的开发者控制台逐段执行。脚本需要同一服务上的 `/test/browser/` 与 `/test/cases/`。直接双击离线文件或访问只部署了 `src/` 的 Pages 站点无法按下列路径导入。

在新加载的页面上运行生命周期回归。脚本会取消任务、重启 Worker 并模拟异常，请避开正在进行的计算。表中各项应显示“通过”，注入重测失败时控制台会有预期的错误日志。

```javascript
const { runLifecycleRegressions } = await import("../test/browser/lifecycle_regression.js");
console.table(await runLifecycleRegressions());
```

生命周期用例覆盖数表软取消、探测超时后的任务派发、并发重启与配置同步。虚拟列表用例覆盖恢复后采用最新定位、`nearest` 保留已可见行的位置、重测失败后继续滚动及压缩滚动的负占位。

[Worker 并发用例](./cases/test_worker_exec.json)由本脚本和 [Node 专项](./node/worker_exec.test.js)共用，独立于编号清单。每项先用 `initial` 初始化，连续派发 `exec(expr, options)` 与 `initEnv(next)`。当前结果应为 `expected`，随后省略选项再算一次应为 `expectedNext`。脚本在结束时恢复原 Worker 配置，具体时序见[配置生效时机](../docs/architecture_and_worker.md#配置生效时机)。

在全新独立浏览器会话中打开计算器，检查函数定义、数表范围、多项式和复根四处的提示态点击与方向键导航。以下脚本会拒绝已有输入或已保存模式的页面，四项均应返回 `passed`。可以在新会话中使用 `npm start -- --port 0` 分配的地址，无需清除已有站点数据。

```javascript
const { runInputRegressions } = await import("../test/browser/input_regression.js");
console.table(runInputRegressions());
```

### 虚拟滚动压缩巡检

在全新独立会话中打开本地服务的 `/dist/Whalgebra.html` 或 `/src/`，在计算器控制台执行。脚本会切到数表结果页，按需生成 200 万行的 `x`、`2x` 和 `3x`，与 `npm test` 共用[数据和巡检步骤](./browser/virtual_scroll_regression.js)。

```javascript
const { startVirtualScrollTest } = await import("../test/browser/virtual_scroll_regression.js");
const vs = await startVirtualScrollTest();
console.table(await vs.runCheck());
```

巡检依次定位到首行、中点、倒数第 50 行和末行。`mounted` 表示目标节点已挂载，`visible` 表示行框与视口相交。`heightDiff` 是实际 `scrollHeight` 减去目标物理高度，单位为 px。若末行已挂载却不可见，检查行外边距和行高取整造成的累计偏差。当前数表的奇数行有额外上边距，浏览器可能出现正偏差。

可用 `vs.jump(1000000, true, "center")`、`vs.top(true)` 和 `vs.bottom(true)` 观察平滑滚动，用 `vs.metrics()` 查看指标。检查结束后执行 `vs.dispose()` 清空测试数表并返回输入页。

```text
test/
├── browser/input_regression.js # 输入提示与字段导航回归
├── browser/lifecycle_regression.js # Worker 与虚拟列表回归
├── browser/virtual_scroll_regression.js # 超长数表数据与压缩滚动巡检
├── browser/test_logic.js  # JSON 用例执行与性能基准
├── browser/case_steps.js  # 底层数值 JSON 步骤的共用执行器
├── cases/                # 测试清单和数据
├── node/                 # node:test 测试及 vm 辅助逻辑
└── web/index.html        # 浏览器测试控制台
```

## 测试集清单

浏览器按钮、单集执行和“运行全部”共用[测试集清单](./cases/test_suites.json)。清单记录 `id`、`title`、`file`、`description` 和 `includeInAll`。文件名为 `test/cases/` 直属 JSON 文件名。编号使用整数，`includeInAll` 必须为布尔值。模式 `0` 按清单顺序运行所有 `includeInAll: true` 的测试集。性能基准由执行器定义，使用 `file: null` 单独运行。

新增测试集时，需在[执行器](./browser/test_logic.js)的 `caseRunners` 中注册对应编号。调用 `test(mode, iframe, {signal, logger, fetch})` 或 `loadWhalgebraTestSuites({signal, fetch})` 时可注入兼容 Fetch 的读取函数。浏览器默认使用原生请求，Node 通过 [fetchCases](./node/helpers/browser_test_harness.js) 读取文件，缓存按读取函数隔离。重复或未注册的编号、空的全量选择、无法读取的清单或用例、无效 JSON、结构错误及空用例集都会报告错误。

## 配置与文件格式

运行前采用核心默认配置 `220 / 0.9 / algebra`，结束后恢复原配置。同一计算核心同时只接受一次测试运行，重复调用会报错，避免多次运行交替改写精度。覆盖优先级由低到高为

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
      "description": ["[normal] Evaluate an integer power"],
      "coeffs": ["2^3+1"],
      "expected": { "result": "9", "expr": "2^3+1" }
    }
  ]
}
```

`description[0]` 用于日志定位，新增用例用非空英文字符串说明覆盖点。配置也兼容 `config` 以及旧字段 `calcAcc`、`outputAcc`、`printMode`。**MathPlus 函数测试的单条 case 只读取嵌套配置**，其他计算分支支持单条顶层配置。

## 表达式用例（1–3）

`test_mathplus_calc_normal_cases.json` 覆盖不同计算精度下的表达式求值，包括微小复数分量、零与极端量级输入、双曲及反双曲函数的级数分支和边界。微小分量通过 `re(...)` 或 `im(...)` 单独取出后断言，避免被复数的显示规则省略。

执行器按下表把 `coeffs` 转成 `WorkerTools.exec(expr, options)` 的参数。索引 1、2 的值优先于当前用例配置。要跳过其中一项并指定后面的选项，可用 `null` 占位。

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
  "description": ["[normal] Evaluate a custom function"],
  "coeffs": ["f(3)", 60, 8, "calc", "output", "[x]^2+1"],
  "expected": { "result": "10", "expr": "f(3)" }
}
```

`expected.expr` 必须对应实际规范化表达式，不一定等于原始输入。显示模式通过 `calcConfig.globalPrintMode` 设置。错误用例的 `expected` 使用错误对象：

```json
{
  "description": ["[error] Reject an empty expression"],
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
  "description": ["[sqrt] Display the square root of a negative number in polar form"],
  "function": "sqrt",
  "args": ["-1"],
  "calcConfig": { "globalPrintMode": "polar", "outputAccuracy": 8 },
  "expected": "1[toPolar]1.5707963"
}
```

参数可用 `{"expr":"1+[i]"}` 表示先计算表达式，或 `{"constant":"pi"}` 表示从常数表构造参数。`expected` 为序列化值，错误分支仍使用 `{"error":"..."}`。

`[cbrt-complex]` 覆盖复数立方根在 36 / 220 位精度下的四象限、正负虚轴、负实轴两侧、原生初值下溢的微小虚部以及极端量级。静态函数期望值由 mpmath 1.3.0 在 2400 位精度下独立计算；表达式用例单独提取、放大虚部，防止显示规则掩盖误差。步骤用例检查冻结输入不变、输入精度沿用、配置只读、两分量噪声传播、±1500000 指数缩放，以及正常收敛不调用通用 `pow/ln/exp/arg/sin/cos`。

### 底层数值步骤用例

`[rational-arithmetic]` 同时检查十进制尾数、精度、舍入噪声、相消和分数规模上限。需要真实舍入残差的 `[input-type:noise]` 用例采用 `1E-1000/3*3E1000-1`，让首步除法超出分数追踪范围。普通档及高精度档分别产生 `-1E-36` 和 `-1E-220` 的残差。相对地，`1/3*3-1` 会精确得到零。

需要检查实例精度、尾数、噪声、引用复用等内部状态时，在对应 JSON 测试集中使用 `steps`，使浏览器控制台和 `npm test` 共用同一断言。`steps` 必须是非空数组，断言放在步骤内部，不再同时指定顶层 `expected`。至少包含一个断言，临时监听和只读配置会在结束或异常后恢复。引用只从步骤变量、有限的内置工具和[同步计算导出](./browser/case_steps.js)中解析。缺失引用、无效指令及步骤定义错误均会失败，也不能匹配为预期的计算异常。仅运行可信仓库中的用例。

```json
{
  "description": ["[big-number] Normalize the mantissa of a tuple"],
  "calcConfig": { "globalCalcAccuracy": 3 },
  "steps": [
    { "let": "value", "value": { "$new": "BigNumber", "args": [[-2, 1200]] } },
    { "actual": { "$ref": "value.mantissa" }, "expected": { "$bigint": "12" } },
    { "actual": { "$ref": "value.power" }, "expected": 0 },
    { "actual": { "$ref": "value.noiseMag" }, "expected": { "$number": "-Infinity" } }
  ]
}
```

- `let` 与 `value` 一起保存步骤值，后续通过 `$ref` 和点路径读取。路径首项也可使用计算核心导出的类名，例如 `MathPlus`、`CalcConfig`。
- `$new` 构造实例，`$call` 调用方法，参数统一使用 `args`，支持嵌套描述；`$get: {value, path}` 读取嵌套调用结果。
- `$bigint` 使用整数字符串或安全整数，`$number` 支持 `"NaN"`、`"Infinity"` 和 `"-Infinity"` 等数值字符串。普通数组和对象按结构递归解析。
- `$map: {items, as, value}` 逐项读取或计算数组；`$clone` 模拟 Worker 的结构化克隆；`$freeze` 冻结输入及其分量以检查不变性。
- `$spy` 监听方法并记录 `args` 和返回的 `result`。`$sequence` 按次序定义回调。每次调用先执行 `steps`，再求值 `result` 或抛出 `error`；两者都能通过 `$ref` 读取该次调用的 `args` 和步骤保存的局部变量。
- 断言使用 `actual`、`expected`，默认深度比较；`compare` 可用 `same`（引用相同）、`notEqual`、`gte`、`lte`、`throws`。`throws` 的字符串期望匹配错误消息片段，异常引用期望检查同一个错误实例。
- `readonlyConfig: true` 在单条用例执行期间保护 `CalcConfig` 的自身可写数据属性，拒绝修改全局精度与输出配置。

## 分析工具用例（5–8）

普通工具用例统一使用 `{description,coeffs,expected}`，其中 `expected` 按对应工具的实际返回对象填写；不要只写准备断言的局部字段。需要验证内部状态或输入不变性时，可使用上述 `steps` 格式。

| 测试集 | coeffs 示例 | 调用 |
| --- | --- | --- |
| 多项式 | `[0,0,1,0,-1]` | `WorkerTools.powerFunctionAnalysis(c.coeffs, c.functions)` |
| 复根 | `[1,2]` | `WorkerTools.radicalFunctionAnalysis(...c.coeffs)` |
| 数表 | `["[x]^2","2[x]",-1,0.5,1]` | `WorkerTools.valueList(...c.coeffs)` |
| 统计 | `[[1,2,3],[2,4,6]]` | `WorkerTools.statisticsCalc(...c.coeffs)` |

多项式用例可在顶层 `functions` 字段提供 `{"f":"[x]+1","g":"2*f([x])"}`。复根和统计用例将该对象作为 `coeffs` 的第三项。数表的范围和步长直接使用前两项中的函数定义。`[value-list:endpoint]` 覆盖分数和角度步长命中终点、精确越界、末点求值以及展示上限。

数值结果通常是字符串，也可能包含 `error`、`null` 等业务哨兵。字段和边界说明见[分析工具文档](../docs/advanced_analysis_tools.md)。

统计用例包含不同 x 量级下的精确线性关系、线性 R² 为零的二次曲线，以及负科学记数法系数的回归方程。检查回归结果时，同时核对模型字段、参数顺序和 `bestModel`。

## 维护步骤

1. 每项计算改进都在 `test/cases/` 添加对应的输入、精度和预期结果。修复缺陷时至少有一条新增用例能在修复前复现、修复后通过。新增常规测试集时更新清单与执行器。日志或宿主行为另用 Node 专项测试覆盖。
2. 核对 JSON 可解析、精度配置和规范化表达式，避免只为使测试通过而改期望值。
3. 修改测试数据或执行器后直接运行 `npm test`。同时修改计算器时，另按[开发流程](../docs/toolchain_and_testing.md#日常开发)同步并验证部署源码。
4. Worker 生命周期或界面改动另在浏览器验证；性能变化单独运行基准，不把不同机器的耗时当作固定断言。
