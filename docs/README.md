# 开发文档

[项目主页](../index.html)的开发模式提供计算器和工具，发布模式提供网页版与安装包。两种模式都不加载计算引擎。JavaScript 示例适用于 `/src/` 或 `/dist/Whalgebra.html` 的开发者控制台，核心类由 `window` 导出。命令的工作目录为仓库根目录。

| 任务 | 文档 |
| --- | --- |
| 在线计算、离线使用与安装包 | [使用方式](../README.md#使用方式) · [计算示例](../README.md#计算示例) |
| 双模式、仅发布、版本来源和下载 | [主页模式](../README.md#主页模式) · [启动参数](../tools/README.md#启动参数) · [版本与下载](../tools/README.md#版本与下载) · [入口与状态](./ui_and_interaction.md#主页模式) |
| 输入多列数据、切换字段、恢复草稿 | [分栏输入与计算](./ui_and_interaction.md#分栏输入与计算) · [键盘行为](./ui_and_interaction.md#键盘行为) |
| 科学记数法、隐式乘法、函数复用、数值类型 | [表达式写法](./math_engine_and_constructors.md#容易混淆的写法) · [编译与复用](./math_engine_and_constructors.md#编译与复用) · [数值构造器](./math_engine_and_constructors.md) |
| MathPlus 各函数原理、实数运算核、阶乘精度和示例 | [MathPlus 函数说明](./mathplus_functions.md) |
| 多项式、复根、数表、统计回归及自定义函数参数 | [数学分析工具](./advanced_analysis_tools.md) · [导出回归方程](./advanced_analysis_tools.md#导出回归方程) |
| 异步调用、配置更新、取消和故障恢复 | [Worker 架构](./architecture_and_worker.md) · [配置生效时机](./architecture_and_worker.md#配置生效时机) |
| 查询常数和运算顺序 | [内置常数](./configuration_and_utilities.md#内置常数) · [词元与优先级](./configuration_and_utilities.md#tokenconfig-与-publicgettokeninfo) |
| 选择计算精度、解释微小分量和零值 | [精度设置](./configuration_and_utilities.md#精度设置的作用范围) · [判零与输出归整](./configuration_and_utilities.md#判零与输出归整) · [复核与精度上限](./math_engine_and_constructors.md#操作数复核与精度上限) |
| 页面模式、输入提交、取消和虚拟列表 | [界面与交互](./ui_and_interaction.md) |
| 本地运维、HTTP 接口与静态站点 | [常用命令](../README.md#常用命令) · [本地 HTTP 接口](../README.md#本地-http-接口) · [生成 Pages 站点](../tools/README.md#生成-pages-站点) · [部署范围](./toolchain_and_testing.md#部署范围) |
| 启动时间、内存、传输量与计算基准 | [性能指标](./toolchain_and_testing.md#性能指标) |
| 代码与提交规范 | [项目开发规范](../AGENTS.md) |
| 工具参数、请求失败与目录恢复 | [工具 API 与错误码](../tools/README.md#web-工具-api) · [目录发布与并发](../tools/README.md#目录发布与并发) · [Node 脚本调用](../tools/README.md#在-node-脚本中调用) |
| 测试控制台与真实 Worker | [运行与取消](../test/README.md#浏览器测试控制台) · [失败日志](../test/README.md#失败日志) · [独立浏览器回归](../test/README.md#独立浏览器回归) |
| 编写与运行 JSON 用例 | [测试集清单](../test/README.md#测试集清单) · [配置与文件格式](../test/README.md#配置与文件格式) · [底层数值步骤](../test/README.md#底层数值步骤用例) |

## 选择计算入口

| 任务 | 入口 | 读取结果 |
| --- | --- | --- |
| 在界面中异步执行表达式 | `await WorkerTools.exec(expr, options)` | `result` 为显示字符串，`expr` 为规范化表达式 |
| 在当前线程同步格式化 | `CalcTools.exec(expr, options)` | 与异步入口相同。两者都可选 [`outputMode: "mid"`](./advanced_analysis_tools.md#calctoolsexec同步格式化计算) |
| 代入变量或继续做数值运算 | `MathPlus.calc(expr, { unknown, acc })` | `[ComplexNumber, canonicalExpr]`，保留可用的精确分数 |
| 重复求值 | `MathPlus.compile` 和 `MathPlus.evalRPN` | 编译一次，每次换入变量，直接得到 `ComplexNumber` |
| 生成数表、求根或统计回归 | [Worker 分析方法](./architecture_and_worker.md#公开计算接口) | 各方法返回不同结构，详见[分析工具](./advanced_analysis_tools.md) |

```javascript
// 异步接口返回 Promise，计算在 Worker 中完成。
const display = await WorkerTools.exec("1/3", { outputAcc: 8 });
console.log(display.result); // "0.33333333"

// 同步接口返回数值对象及规范化表达式。
const [value] = MathPlus.calc("2[x]+1", { unknown: 3 });
console.log(value.toString()); // "7"
```

同步接口会占用当前线程。页面中的耗时任务应使用 `WorkerTools`。`exec` 没有 `unknown` 选项，需要异步代入变量时可用 `WorkerTools.exec("f(3)", { f: "2[x]+1" })`。

## 数值传递

数值对象的 `noiseMag` 会影响后续判零和角度归约。继续计算时优先传递对象，跨 Worker 时可用 `outputMode: 'mid'` 返回的 `result` 和 `noiseMag` 恢复对象。具体约束见[数值构造器](./math_engine_and_constructors.md)和[公共归整工具](./configuration_and_utilities.md)。
