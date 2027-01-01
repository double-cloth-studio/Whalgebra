# 测试手册

测试范围包括 Node 回归、浏览器计算控制台与界面交互。运行环境为 Node.js 20+，命令的工作目录为项目根目录。

## 运行与覆盖

| 要验证的内容 | 在项目根目录执行 |
| --- | --- |
| 全部 Node 回归、计算用例与发行版比对 | `npm test` |
| 单文件和 Pages 源码一致性 | `npm run test:dist` |
| 文档链接、标题锚点、工作台资源、表单端点与 Pages 站点 | `node --test test/node/project_files.test.js` |
| 清单中的全量计算用例、方法别名下的候选值规则 | `node --test test/node/browser_suites.test.js` |
| 用例格式、配置恢复和执行器行为 | `node --test test/node/test_runner.test.js` |
| Worker 接收计算请求与更新配置的顺序 | `node --test test/node/worker_exec.test.js` |
| 数表虚拟滚动压缩、定位和高度守恒 | `node --test test/node/virtual_scroll.test.js` |
| 解析、角度、求根和统计的专项检查 | `node --test test/node/expression_compile.test.js test/node/trigonometry.test.js test/node/power_function.test.js test/node/statistics.test.js` |
| 主页模式、版本与下载、服务和工具界面 | `node --test test/node/server.test.js test/node/tool_ui.test.js` |
| 资源处理与目录发布 | `node --test test/node/reverse_build.test.js test/node/svg_compressor.test.js` |
| 服务启动和字体传输 | `npm run benchmark` |

`npm test` 对应 `test/node/` 下的 `node --test`，Windows 和 Linux 均自动发现 `*.test.js`。Node 与浏览器共用 JSON 用例和执行器。Node vm 中的计算核心取自 `dist/Whalgebra.html`，`WorkerTools` 默认使用同步替身。真实 Worker、DOM 和页面交互由浏览器覆盖。

Windows 下的目录边界与回滚测试依赖临时目录中的目录联接（`junction`）。`EPERM: operation not permitted, symlink` 表示运行环境不允许创建相应的路径别名。

### 各专项检查的范围

| 编号 | 用例文件 | 主要覆盖范围 |
| --- | --- | --- |
| 1–3 | 表达式的[综合](./cases/test_mathplus_calc_complex_cases.json)、[正确](./cases/test_mathplus_calc_normal_cases.json)和[错误](./cases/test_mathplus_calc_error_cases.json)分支 | 解析、规范化回显、数值结果、`mid` 恢复和错误消息 |
| 4 | [MathPlus](./cases/test_mathplus_functions.json) | 数值构造、精确分数、舍入噪声、复数半整数幂、取模除数、反函数选支、编译复用及精度上限处的候选值 |
| 5 | [多项式](./cases/test_power_function.json) | 近重根、近似对称四次多项式、系数量级悬殊的三四次方程、回代与韦达乘积、只读配置下的升精重算 |
| 6 | [复根](./cases/test_radical_function.json) | 正整数次数、精确分数、零根和展示上限 |
| 7 | [数表](./cases/test_func_value_list.json) | 范围表达式中的自定义函数、端点复核、零步长和单点采样 |
| 8 | [统计](./cases/test_statistics.json) | 样本复核的 220 位上限、全零因变量、参数唯一性、七种模型的[导出方程](../docs/advanced_analysis_tools.md#导出回归方程)回代、大偏移指数回归的原点和评分 |

[Node 专项](./node/)覆盖宿主环境、算法分支和文件行为。

- `browser_suites.test.js` 另在独立环境中替换二元运算的方法名，复用 `[operand:fallback]` 步骤，检查规则是否仍由词元配置决定。
- `statistics.test.js` 检查普通档的 48 位拟合、高精度档的 220 位上限及自定义精度 208 位和 209 位的边界，确保显示与导出共用一次线性拟合和一次二次拟合。
- `expression_compile.test.js` 检查冻结的词元配置、复核与候选值规则注册、规范化文本、逆波兰指令、语法错误以及深层嵌套。数值求值断言由 JSON 用例执行。
- `trigonometry.test.js` 捕获大角度归约的精度警告，检查不同目标精度、输入噪声和超限异常。正弦与余弦的数值期望保留在 MathPlus 用例中。
- `power_function.test.js` 捕获求根校验的警告，检查逐根残差或整组系数校验失败时的升精路径、上限警告及全局配置不变性。
- `reverse_build.test.js` 和 `svg_compressor.test.js` 直接运行 CLI 并检查路径、冲突、发布、失败回滚及生成内容。
- `server.test.js` 覆盖本机与局域网、安装包选择、Git LFS 指针、下载类型、同源与路径限制、字体验证缓存、工具并发和 SVG 预览。
- `distribution.test.js` 在系统临时目录重新生成部署文件并逐一比对。`project_files.test.js` 验证外围页面引用、表单 API 与文档相对链接和标题锚点。
- `tool_ui.test.js` 使用轻量 DOM 替身检查主页切换与下载、表单响应和焦点、请求超时、失败重连、重复提交、覆盖确认、设置恢复、首帧前取消、JSON 分批展开与日志滚动。
- [虚拟滚动专项](./node/virtual_scroll.test.js)在 vm 中运行发行版的 `PrintManager.printListRenderer`。用 20 px 固定行高和 100 px 视口检查 12,000,000 px 压缩阈值、200 万行数表的跳转与三列内容、窗口大小、负边距、近底部缓冲行裁剪和平滑滚动中断。帧时钟和 DOM 由 Node 模拟，真实样式对高度的影响见[浏览器巡检](#虚拟滚动压缩巡检)。
- `test_runner.test.js` 覆盖清单读取失败后的重试、无效用例、配置恢复、同一计算核心的并发运行限制及步骤断言。
- `worker_exec.test.js` 在独立的 vm 中运行发行版生成的 Worker 脚本，用微任务保证配置更新先于计算计时器执行。它与浏览器生命周期回归共用 [Worker 并发用例](./cases/test_worker_exec.json)，检查当前任务、后续任务和单次显式选项的计算精度、输出精度与复数显示模式。

计算器的实时预览、提交、取消与浮层状态见[交互结果](../docs/ui_and_interaction.md#交互结果)。

### 主页和工作台状态

| 场景 | 预期结果 |
| --- | --- |
| 双模式的 `/`、`/#development` 或未知片段 | 四个开发入口和服务状态可见，品牌链接指向单文件 |
| `--release`，含与 `--lan` 组合 | 根地址仅显示发布页，`#development` 无效。右上角显示仓库和发行列表入口。工具 API、测试页、工具页及单文件版均返回 404 |
| [Pages 静态站点](../tools/README.md#生成-pages-站点) | 在 `/Whalgebra/` 下打开首页及 `#development` 都只显示 Release。无本地脚本和 API 请求，网页版、字体和样式均从站点子目录加载。点击平台按钮直接下载 `./dist/` 下对应的原文件，页面地址保持不变 |
| `/#release` | 仅显示网页版、Windows x64 和 Android 三个发布入口，品牌链接指向网页版，不发起工具探活 |
| 主页链接 | 点击或按 `Enter` 打开徽标、计算器、测试控制台和资源工具均在当前页导航。切换模式和下载不新增标签页。GitHub 仓库和发行列表在新标签页打开 |
| 返回工作台 | 测试或工具任务运行时，`Workspace ↗` 打开新标签页，原页保留任务。完成、报错或取消后，`Workspace` 在当前页打开 |
| 本地与 Pages 的安装包下载 | 点击、轻触或按 `Enter` 激活可用链接，仅对应卡片在版本位置显示 `Starting download…`，3 秒后恢复。重复激活重新计时，禁用时无提示 |
| 键盘切换、刷新、浏览器前进与后退 | 活动链接的 `aria-current` 与地址一致。隐藏内容不能获得焦点。手机布局的入口位于预览上方 |
| 版本标记缺失、无版本安装包 | 对应版本与分隔符省略，其他版本和链接不受影响 |
| 同平台多个安装包 | 最高可用版本优先，按数字比较。文件名、下载内容与 [发布信息](../tools/README.md#版本与下载) 一致 |
| 无本地安装包、仅 Git LFS 指针或接口不可用 | 对应按钮显示 `Unavailable`，无下载地址，无法点击或聚焦，其他可用平台不受影响 |
| 文件预览 | 测试与两个工具禁用，发布模式无开发提示 |
| 双模式局域网预览 | 测试和下载可用，两个工具禁用，工具 API 返回 403，非发布文件受路径限制 |
| 工具表单 | 逆向构建与 SVG 的设置互相独立。取消覆盖、全部失败或空输入均保留已有产物。具体边界见[工具手册](../tools/README.md) |

## 浏览器测试控制台

开发模式的 `/test/web/` 通过 iframe 加载 `dist/Whalgebra.html`。表达式与分析接口调用真实 Worker，MathPlus 静态方法和 `steps` 用例直接在 iframe 中同步执行。拆分版的资源由 `/src/` 独立提供。

| 状态或操作 | 行为 |
| --- | --- |
| `Engine connected` | 测试清单和计算核心均可用，测试按钮可操作 |
| `Run all tests` | 按[清单](./cases/test_suites.json)执行第 1–8 组。第 9 组[性能基准](../docs/toolchain_and_testing.md#性能指标)和[独立浏览器回归](#独立浏览器回归)单独运行 |
| 读取失败 | 清单与用例请求的超时为 15 秒。清单失败时可用 `Reload test suites` 重载，成功的清单在页面内缓存 |
| 取消 | 运行时焦点移到 `Cancel test`。等待首帧时也能取消。用例之间约每 8 ms 让出事件循环，Worker 取消和恢复完成后允许重新运行 |
| 日志 | 按执行顺序分组显示，运行中显示通过与失败数。日志栏右上角的 `Clear` 清空已显示和待显示的日志，不中断运行或重置本轮计数。日志仅在本页保留，新一轮开始时若超过 4,000 条记录（含分隔线），仅清理上一轮之前的记录 |
| 自动滚动 | `Auto-scroll` 的设置保存在 `localStorage`。关闭后可向上查看早期结果，重新开启时定位到最新记录。连续运行后核对末行可见、早期用例仍可展开 |
| JSON 详情 | 点击用例的 `Details` 或聚焦后按 `Enter` 或空格，首次展开时读取字段。每次最多显示 200 项，`Show more` 继续读取并聚焦首个新项。`[Circular]` 表示当前分支存在循环引用 |

### 失败日志

| 字段 | 含义 |
| --- | --- |
| 测试集编号、`Case`、`description[0]` | 对应清单文件、从 1 开始的数组序号与用例描述 |
| `[Failed]` | `Input`、`Expected`、`Actual` 分别为输入、期望与实际值 |
| `Actual.checks` | 步骤断言的逐项结果，`pass: false` 标记失败项 |
| `MidResultCheck` | 第 1、2 组中由 `mid` 元组和 `noiseMag` 恢复的结果与显示配置是否一致 |
| `ReferenceCheck` | `referenceExpr` 指定的独立结果、回显再计算、语法检查的占位值和规范化文本是否一致 |

## 独立浏览器回归

下列脚本适用于项目双模式服务下 `/dist/Whalgebra.html` 或 `/src/` 的开发者控制台，依赖同源的 `/test/browser/` 和 `/test/cases/`。仅发布服务、离线单文件与 GitHub Pages 均不提供测试脚本。

生命周期回归会取消任务、重启 Worker 并模拟异常，适合独立会话。正常结果为各项均显示“通过”。重测失败的模拟用例包含预期错误日志。

```javascript
const { runLifecycleRegressions } = await import("../test/browser/lifecycle_regression.js");
console.table(await runLifecycleRegressions());
```

生命周期用例覆盖数表软取消、探测超时后的任务派发、并发重启与配置同步。虚拟列表用例覆盖恢复后采用最新定位、`nearest` 保留已可见行的位置、重测失败后继续滚动及压缩滚动的负占位。

[Worker 并发用例](./cases/test_worker_exec.json)由该脚本和 [Node 专项](./node/worker_exec.test.js)共用，独立于编号清单。`initial` 是请求接收时的配置，`next` 是更新配置。`expected` 适用于已接收的请求，`expectedNext` 适用于更新后的默认请求。详见[配置生效时机](../docs/architecture_and_worker.md#配置生效时机)。

输入回归覆盖函数定义、数表范围、多项式和复根四处的提示态点击与方向键导航。脚本仅接受既无输入也无已保存模式的独立会话，正常结果为四项 `passed`。

```javascript
const { runInputRegressions } = await import("../test/browser/input_regression.js");
console.table(runInputRegressions());
```

### 虚拟滚动压缩巡检

[虚拟滚动脚本](./browser/virtual_scroll_regression.js)与 `npm test` 共用 200 万行的 `x`、`2x` 和 `3x` 数据，按需生成可见行。适用环境为独立浏览器会话中的本地计算器页面。

```javascript
const { startVirtualScrollTest } = await import("../test/browser/virtual_scroll_regression.js");
const vs = await startVirtualScrollTest();
console.table(await vs.runCheck());
```

目标包括首行、中点、倒数第 50 行和末行。`mounted` 表示目标节点已挂载，`visible` 表示行框与视口相交。`heightDiff` 为实际 `scrollHeight` 减去目标物理高度，单位为 px。奇数行额外的上边距和行高取整可能造成正偏差，导致已挂载的末行不可见。

`vs.jump(1000000, true, "center")`、`vs.top(true)` 和 `vs.bottom(true)` 提供平滑定位。`vs.metrics()` 返回指标。`vs.dispose()` 清空测试数表并返回输入页。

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

常规测试集编号与[执行器](./browser/test_logic.js)的 `caseRunners` 注册项一一对应。调用 `test(mode, iframe, {signal, logger, fetch})` 或 `loadWhalgebraTestSuites({signal, fetch})` 时可注入兼容 Fetch 的读取函数。浏览器默认使用原生请求，Node 通过 [fetchCases](./node/helpers/browser_test_harness.js) 读取文件，缓存按读取函数隔离。相同读取函数的并发清单请求在未指定 `signal` 时共用一次读取。可取消的请求独立运行，失败不会缓存。重复或未注册的编号、空的全量选择、无法读取的清单或用例、无效 JSON、结构错误及空用例集都会报告错误。

## 配置与文件格式

运行前采用核心默认配置 `220 / 0.9 / algebra`，结束后恢复原配置。同一计算核心同时只接受一次测试运行，重复调用会报错，避免多次运行交替改写精度。覆盖优先级由低到高为

```text
默认值 < 清单中的测试集配置 < case 文件级配置 < 单条 case 配置
```

用例文件支持数组和含 `cases` 数组的对象。下例通过 `calcConfig` 指定文件级配置。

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

`description[0]` 必须是非空字符串，控制台按原文显示。编写用例时使用英文说明。配置也兼容 `config` 以及字段别名 `calcAcc`、`outputAcc`、`printMode`。**MathPlus 函数测试的单条 case 只读取嵌套配置**，其他计算分支支持单条顶层配置。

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

`expected.expr` 必须对应实际规范化表达式，不一定等于原始输入。显示模式通过 `calcConfig.globalPrintMode` 设置。错误用例的 `expected` 为错误对象。

```json
{
  "description": ["[error] Reject an empty expression"],
  "coeffs": [""],
  "expected": { "error": "[MathPlus] syntax error: Input is empty." }
}
```

`[parser-regression]` 用例覆盖 36 / 220 位精度下的绝对值前括号补全、隐式乘法分母、前中后缀运算优先级、右结合幂、嵌套二元函数、函数调用和语法检查。`[parser-regression:error]` 覆盖参数、逗号、空括号和非法词元的错误信息。

### 隐式乘法分母回归

`[implicit-denominator]` 覆盖 36 / 220 位精度、连续正负号、右结合幂、显式乘除、函数参数边界，以及完整和缺失闭合符号的嵌套绝对值。`[implicit-denominator:error]` 检查参数不完整时的报错。

例如 `1/2abs-2` 和 `1/2|-2|` 得到 `0.25`，`1/2abs2^-2` 和 `1/2(2)^-2` 得到 `2`。规范化回显必须能够重新计算，分母不能在负指数或绝对值结束前提前闭合。

用例中的 `referenceExpr` 使用显式乘法与括号独立核对数学期望，并检查回显可重新计算、语法检查与计算模式的规范化表达式相同。`expression_compile.test.js` 另行断言原输入与回显的完整逆波兰指令一致。

`[scope-denominator]` 用例覆盖多个同级括号、逗号参数边界、嵌套隐式乘法分母、缺失括号与绝对值的补全，以及实数和复数输入。`1/2(1/3[x])` 应回显为 `1/(2[cdot](1/(3[cdot][x])))`。`(1/2[x])(3[x])` 的回显重新计算须与原输入一致。对应错误用例使用 `[scope-denominator:error]`。Node 专项还检查一万层嵌套分母完整与缺失闭合符号时均可编译。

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

`[cbrt-complex]` 覆盖复数立方根在 36 / 220 位精度下的四象限、正负虚轴、负实轴两侧、原生初值下溢的微小虚部以及极端量级。表达式用例单独提取、放大虚部，防止显示规则掩盖误差。步骤用例检查冻结输入不变、输入精度沿用、配置只读、两分量噪声传播、±1500000 指数缩放，以及正常收敛不调用通用 `pow/ln/exp/arg/sin/cos`。

### 底层数值步骤用例

`[rational-arithmetic]` 同时检查十进制尾数、精度、舍入噪声、相消和分数规模上限。需要真实舍入残差的 `[input-type:noise]` 用例采用 `1E-1000/3*3E1000-1`，让首步除法超出分数追踪范围。普通档及高精度档分别产生 `-1E-36` 和 `-1E-220` 的残差。相对地，`1/3*3-1` 会精确得到零。

需要检查实例精度、尾数、噪声、引用复用等内部状态时，在对应 JSON 测试集中使用 `steps`，使浏览器控制台和 `npm test` 共用同一断言。`steps` 必须是非空数组，断言放在步骤内部，不能同时指定顶层 `expected`。至少包含一个断言，临时监听和只读配置会在结束或异常后恢复。引用只从步骤变量、有限的内置工具和[同步计算导出](./browser/case_steps.js)中解析。缺失引用、无效指令及步骤定义错误均会失败，也不能匹配为预期的计算异常。仅运行可信仓库中的用例。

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
- `$new` 构造实例，`$call` 调用方法，参数统一使用 `args`，支持嵌套描述。`$get: {value, path}` 读取嵌套调用结果。
- `$bigint` 使用整数字符串或安全整数，`$number` 支持 `"NaN"`、`"Infinity"` 和 `"-Infinity"` 等数值字符串。普通数组和对象按结构递归解析。
- `$map: {items, as, value}` 逐项读取或计算数组。`$clone` 模拟 Worker 的结构化克隆。`$freeze` 冻结输入及其直接分量以检查不变性。禁止冻结计算核心导出的共享对象。
- `$spy` 监听方法并记录 `args` 和返回的 `result`。`$sequence` 按数组顺序定义回调，每项可含 `steps` 数组，`result` 与 `error` 互斥。回调的 `result` 或 `error` 可通过 `$ref` 引用本次 `args` 和 `steps` 保存的局部变量。
- 断言使用 `actual`、`expected`，默认深度比较。`compare` 可用 `same`（引用相同）、`notEqual`、`gte`、`lte`、`throws`。`throws` 的字符串期望匹配错误消息片段，异常引用期望检查同一个错误实例。
- `readonlyConfig: true` 在单条用例执行期间保护 `CalcConfig` 的自身可写数据属性，拒绝修改全局精度与输出配置。

## 分析工具用例（5–8）

普通工具用例统一使用 `{description,coeffs,expected}`，其中 `expected` 包含工具返回对象的全部字段。需要验证内部状态或输入不变性时，可使用上述 `steps` 格式。

| 测试集 | coeffs 示例 | 调用 |
| --- | --- | --- |
| 多项式 | `[0,0,1,0,-1]` | `WorkerTools.powerFunctionAnalysis(c.coeffs, c.functions)` |
| 复根 | `[1,2]` | `WorkerTools.radicalFunctionAnalysis(...c.coeffs)` |
| 数表 | `["[x]^2","2[x]",-1,0.5,1]` | `WorkerTools.valueList(...c.coeffs)` |
| 统计 | `[[1,2,3],[2,4,6]]` | `WorkerTools.statisticsCalc(...c.coeffs)` |

多项式用例可在顶层 `functions` 字段提供 `{"f":"[x]+1","g":"2*f([x])"}`。复根和统计用例将该对象作为 `coeffs` 的第三项。数表的范围和步长直接使用前两项中的函数定义。`[value-list:endpoint]` 覆盖分数和角度步长命中终点、精确越界、末点求值以及展示上限。

数值结果通常是字符串，也可能包含 `error`、`null` 等业务哨兵。字段和边界说明见[分析工具文档](../docs/advanced_analysis_tools.md)。

统计用例包含不同 x 量级下的精确线性关系、线性 R² 为零的二次曲线，以及负科学记数法系数的回归方程。回归断言涵盖模型字段、参数顺序和 `bestModel`。

## 用例归属

[计算用例](./cases/)集中保存输入、精度和预期结果，Node 与浏览器使用同一份数值断言。日志、文件、HTTP 与宿主行为由 [Node 专项](./node/)覆盖。计算改动的回归要求见[项目规范](../AGENTS.md#模块边界)，源码一致性见[单文件与拆分源码](../docs/toolchain_and_testing.md#单文件与拆分源码)。
