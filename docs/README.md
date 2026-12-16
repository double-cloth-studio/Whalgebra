# 开发文档

本文档对应仓库中的 Whalgebra 网页版。初次使用可从[计算示例](../README.md#计算示例)开始。命令在项目根目录运行，计算 API 示例在 `/src/` 或 `/dist/Whalgebra.html` 的开发者控制台运行。核心类通过 `window` 导出。工作台首页没有加载这些类。

| 任务 | 文档 |
| --- | --- |
| 启动、离线使用、了解目录 | [项目说明](../README.md)与[系统架构图](../README.md#系统架构) |
| 输入多列数据、切换字段、恢复草稿 | [分栏输入与计算](./ui_and_interaction.md#分栏输入与计算) · [键盘行为](./ui_and_interaction.md#键盘行为) |
| 科学记数法、隐式乘法、函数复用、数值类型 | [表达式写法](./math_engine_and_constructors.md#容易混淆的写法) · [编译与复用](./math_engine_and_constructors.md#编译与复用) · [数值构造器](./math_engine_and_constructors.md) |
| MathPlus 各函数原理、实数运算核、阶乘精度和示例 | [MathPlus 函数说明](./mathplus_functions.md) |
| 多项式、复根、数表、统计回归及自定义函数参数 | [数学分析工具](./advanced_analysis_tools.md) · [导出回归方程](./advanced_analysis_tools.md#导出回归方程) |
| 异步调用、配置更新、取消和故障恢复 | [Worker 架构](./architecture_and_worker.md) · [配置生效时机](./architecture_and_worker.md#配置生效时机) |
| 查询常数和运算顺序 | [内置常数](./configuration_and_utilities.md#内置常数) · [词元与优先级](./configuration_and_utilities.md#tokenconfig-与-publicgettokeninfo) |
| 选择计算精度、解释微小分量和零值 | [精度设置](./configuration_and_utilities.md#精度设置的作用范围) · [判零与输出归整](./configuration_and_utilities.md#判零与输出归整) · [复核与精度上限](./math_engine_and_constructors.md#操作数复核与精度上限) |
| 页面模式、输入提交、取消和虚拟列表 | [界面与交互](./ui_and_interaction.md) |
| 修改、同步、测试和部署流程 | [工具链与验证](./toolchain_and_testing.md) |
| 复现工具链基准和解读性能数据 | [性能记录](./toolchain_and_testing.md#性能记录) |
| 代码维护边界与提交前检查 | [项目开发规范](../AGENTS.md) |
| CLI 参数、路径限制与脚本集成 | [工具手册](../tools/README.md) · [在 Node 脚本中调用](../tools/README.md#在-node-脚本中调用) |
| 定位失败、添加 JSON 用例、验证真实 Worker | [测试手册](../test/README.md) · [独立浏览器回归](../test/README.md#独立浏览器回归) |

## 选择计算入口

| 任务 | 入口 | 读取结果 |
| --- | --- | --- |
| 在界面中异步执行表达式 | `await WorkerTools.exec(expr, options)` | `result` 为显示字符串，`expr` 为规范化表达式 |
| 在当前线程同步格式化 | `CalcTools.exec(expr, options)` | 与异步入口相同。两者都可选 [`outputMode: "mid"`](./advanced_analysis_tools.md#calctoolsexec同步格式化计算) |
| 代入变量或继续做数值运算 | `MathPlus.calc(expr, { unknown, acc })` | `[ComplexNumber, canonicalExpr]`，保留可用的精确分数 |
| 重复求值 | `MathPlus.compile` 和 `MathPlus.evalRPN` | 编译一次，每次换入变量，直接得到 `ComplexNumber` |
| 生成数表、求根或统计回归 | [Worker 分析方法](./architecture_and_worker.md#公开计算接口) | 各方法返回不同结构，详见[分析工具](./advanced_analysis_tools.md) |

```javascript
// 界面调用：返回 Promise，在 Worker 中计算
const display = await WorkerTools.exec("1/3", { outputAcc: 8 });
console.log(display.result); // "0.33333333"

// 同步计算：返回数值对象及规范化表达式，适合组合运算
const [value] = MathPlus.calc("2[x]+1", { unknown: 3 });
console.log(value.toString()); // "7"
```

同步接口会占用当前线程。页面中的耗时任务应使用 `WorkerTools`。`exec` 没有 `unknown` 选项，需要异步代入变量时可用 `WorkerTools.exec("f(3)", { f: "2[x]+1" })`。

## 维护原则

计算器接口参数和返回结构可在 [src/js/](../src/js/) 中查阅。工具、测试和文档可以独立维护，使用 `npm run test:dist` 只读比对交付内容。计算器改动的授权范围与同步步骤见[开发流程](./toolchain_and_testing.md#日常开发)。

数值对象的 `noiseMag` 会影响后续判零和角度归约。继续计算时优先传递对象，跨 Worker 时可用 `outputMode: 'mid'` 返回的 `result` 和 `noiseMag` 恢复对象。具体约束见[数值构造器](./math_engine_and_constructors.md)和[公共归整工具](./configuration_and_utilities.md)。
