# 开发文档

这些文档对应当前仓库实现。命令在项目根目录运行；计算 API 示例在 `src/index.html` 或 `dist/Whalgebra.html` 的开发者控制台运行。核心类通过 `window` 导出，没有 npm 包或 ES module 导入入口。

| 任务 | 文档 |
| --- | --- |
| 启动、离线使用、了解目录 | [项目说明](../README.md)与[系统架构图](../README.md#系统架构) |
| 表达式编译复用、复数、大数和精度 | [计算引擎与构造器](./math_engine_and_constructors.md) |
| MathPlus 各函数原理、实数运算核、阶乘精度和示例 | [MathPlus 函数说明](./mathplus_functions.md) |
| 多项式、复根、数表、统计回归及自定义函数参数 | [数学分析工具](./advanced_analysis_tools.md) · [导出回归方程](./advanced_analysis_tools.md#导出回归方程) |
| 异步调用、取消和故障恢复 | [Worker 架构](./architecture_and_worker.md) |
| 配置、常数、词元优先级和噪声归整 | [配置与公共工具](./configuration_and_utilities.md) |
| 页面模式、输入提交、取消和虚拟列表 | [界面与交互](./ui_and_interaction.md) |
| 修改、同步、测试和部署流程 | [工具链与验证](./toolchain_and_testing.md) |
| 复现工具链基准和解读性能数据 | [性能记录](./toolchain_and_testing.md#性能记录) |
| 代码维护边界与提交前检查 | [项目开发规范](../AGENTS.md) |
| CLI 参数与路径限制 | [工具手册](../tools/README.md) |
| JSON 用例格式与测试配置 | [测试手册](../test/README.md) |

## 选择计算入口

```javascript
// 界面调用：返回 Promise，在 Worker 中计算
const display = await WorkerTools.exec("1/3", { outputAcc: 8 });
console.log(display.result); // "0.33333333"

// 同步计算：返回数值对象及规范化表达式，适合组合运算
const [value] = MathPlus.calc("2[x]+1", { unknown: 3 });
console.log(value.toString()); // "7"
```

`CalcTools.exec` 是 `WorkerTools.exec` 对应的同步格式化入口。同步接口会占用当前线程；页面中的耗时任务应使用 `WorkerTools`。

## 维护原则

计算器接口参数和返回结构可在 [src/js/](../src/js/) 中查阅。工具、测试和文档可以独立维护，使用 `npm run test:dist` 只读比对交付内容。计算器改动的授权范围与同步步骤见[开发流程](./toolchain_and_testing.md#日常开发)。

数值对象的 `noiseMag` 会影响后续判零和角度归约。继续计算时优先传递对象，跨 Worker 时可用 `outputMode: 'mid'` 返回的 `result` 和 `noiseMag` 恢复对象。具体约束见[数值构造器](./math_engine_and_constructors.md)和[公共归整工具](./configuration_and_utilities.md)。
