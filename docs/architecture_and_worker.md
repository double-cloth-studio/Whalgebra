# Worker 架构与任务生命周期

单文件版与 Pages 版共用同一套[异步调度逻辑](../src/js/asynchronous_logic.js)。界面通过 `WorkerTools` 将计算交给 Web Worker，避免同步大数运算长期占用主线程。

## 调用路径

```text
UI → WorkerTools → SyncWorker → Worker 中的 CalcTools / 分析工具
                        ← 带任务 ID 的结果或错误 ←
```

`SyncWorker` 把依赖类、静态状态和可调用函数序列化，生成 Blob URL 并启动 Worker，因此单文件版无需额外 `worker.js`。Worker 有独立上下文，参数和结果通过结构化克隆传输，不能直接访问主线程 DOM 或闭包变量。销毁时释放 Blob URL。

结构化克隆不保留自定义类原型。传递计算结果时使用 `outputMode: 'mid'` 的元组和噪声字段，在接收端重建数值对象。不要将主线程的 `BigNumber` 或 `ComplexNumber` 实例直接当作跨线程数值协议。

`SyncWorker` 在构造时校验配置并固化可调用函数名与 Worker 脚本。后续修改传入的配置对象不会改变此实例的函数表或重启后的脚本。

`WorkerTools` 按需创建单例 Worker。公开方法自动等待环境同步，无需轮询。`isReady` 表示实例存在、未终止且已完成当前环境同步。`isRestarting` 表示重启 Promise 尚未结束。

`_restoreState()` 以主线程的最新配置快照为准。同步期间的配置变化会触发补发。过期同步无权终止新 Worker。`CalcConfig` 在 Worker 未就绪或重启时暂停单项同步。

## 公开计算接口

```javascript
const r = await WorkerTools.exec("1+[i]", {
    calcAcc: 60,
    outputAcc: 8,
    printMode: 'polar'
});
console.log(r.result); // "1.4142136[toPolar]0.78539816"
```

`exec(expr, options)` 支持 `calcAcc`、`outputAcc`、`printMode`、`calcMode`、`outputMode`、`f`、`g`，只覆盖当前任务的参数。响应包含 `result` 和 `expr`。`outputMode: 'mid'` 时 `result` 是含 `bigint` 的内部元组，响应还包含实部、虚部的 `noiseMag`。默认输出的 `result` 为字符串。完整语义见 [CalcTools](./advanced_analysis_tools.md)。

分析方法的参数及返回结构与对应的同步工具一致，异步接口返回 Promise。

| WorkerTools 方法 | 同步实现 |
| --- | --- |
| `powerFunctionAnalysis(list, functions)` | `PowerFunctionTools.powerFunctionAnalysis` |
| `statisticsCalc(listA, listB, options)` | `StatisticsTools.statisticsCalc` |
| `radicalFunctionAnalysis(z, n, functions)` | `RadicalFunctionTools.radicalFunctionAnalysis` |
| `valueList(f, g, start, step, end)` | `FuncValueListTools.valueList` |

前三个方法的最后一个参数可省略，传入 `{f, g}` 时仅供本次任务的输入表达式使用。统计接口还可在同一对象中传入 `includeExportEquation: true`，获取供计算使用的[导出回归方程](./advanced_analysis_tools.md#导出回归方程)。数表的范围表达式使用本次传入的 `f`、`g`。

## 配置生效时机

配置接口包括 `setCalcAccuracy` / `getCalcAccuracy`、`setOutputAccuracy` / `getOutputAccuracy`、`setPrintMode` / `getPrintMode`，均返回 Promise。直接调用 setter 或 `initEnv({ calcAcc, outputAcc, printMode })` 只修改当前 Worker，重启后仍以主线程 [`CalcConfig`](./configuration_and_utilities.md#精度设置的作用范围) 为准。

`exec` 的配置以 Worker **收到请求时**为准。`calcAcc`、`outputAcc` 和 `printMode` 的显式选项优先，包括 `outputAcc: 0`。已接收任务的参数不受后续配置更新影响，尚在等待初始化或重启的任务未派发。

例如计算精度为 36 位、显示模式为 `algebra`，输出精度从 12 位变为 3 位时，同一表达式的结果由请求接收时机决定。

| 请求 | `result` |
| --- | --- |
| 配置更新前已收到的 `exec("1/7")` | `"0.142857142857"` |
| 配置更新完成后新发的 `exec("1/7")` | `"0.143"` |

该顺序由 [Worker 并发用例](../test/cases/test_worker_exec.json)验证。四个分析方法使用 Worker 的默认精度，不接受 `exec` 的单次精度选项。并发和取消的覆盖范围见[独立浏览器回归](../test/README.md#独立浏览器回归)。

## 超时、取消与恢复

- `SyncWorker.exec(name, { args, transfer, timeout, cancellable })` 要求函数已注册，`args` 和 `transfer` 为数组，`timeout` 为有限毫秒数，`cancellable` 为布尔值。无效参数在派发前同步抛错。默认 `timeout: 0`，有限非正值关闭计时。正数从发送任务时开始计时。超时以 `TimeoutError` 拒绝该任务并发送协作式取消信号，迟到响应会被忽略。
- `WorkerTools` 通常在初始化、重启和取消探测完成后派发任务，派发后使用 60 秒超时。首次启动或重启时，每次环境快照同步使用 10 秒超时。
- `SyncWorker.cancel()` 拒绝可取消任务，并发送取消信号。同步数学运算运行期间无法处理消息，软取消本身不能立即停止它。
- `WorkerTools.valueList()` 约每 16 毫秒在采样点之间让出事件循环，使 Worker 能接收取消消息并停止后续采样。单点计算阻塞时仍由宽限期保障恢复。
- `await WorkerTools.cancelWorker()` 作废旧业务任务，包括尚未派发的任务。首次初始化期间只更新取消标识，环境同步继续进行。已有重启时，取消请求等待同一次重启完成，并传播重启错误。Worker 已就绪时，软取消已派发任务并在 150 毫秒宽限期内探测响应，超时则重启。取消后提交的新任务会等探测及可能触发的重启、环境同步完成后再派发。
- `await WorkerTools.restart()` 重建已有 Worker，并恢复主线程最新的计算精度、输出精度和显示模式。尚未创建 Worker 时不做操作。
- 并发请求共用当前重启。该次重启失败后，等待中的请求收到同一错误，下一次独立调用仍可尝试恢复。

意外终止或超时会触发恢复，但**失败任务不会自动重试**，调用方仍收到原错误。60 秒任务超时不包含等待初始化、取消探测和重启的时间。恢复也可能延长 Promise 拒绝前的等待。普通语法/数学错误、`CancellationError` 和主动终止产生的 `TerminationError` 直接报告，不因这些错误自动重启。

```javascript
try {
    const r = await WorkerTools.exec("100!");
    console.log(r.result);
} catch (error) {
    if (!['CancellationError', 'TerminationError'].includes(error.name)) {
        console.error(error.message);
    }
}
```

`PrintManager` 分别用 `_currentRequestId` 和 `exeRequestId` 判定实时预览和正式结果是否有效。`cancelMode0Preview()` 同时作废已启动的预览并清空防抖队列。Worker 的取消与重启由调用方管理。详见[界面与交互](./ui_and_interaction.md)。

编辑区提交另由 `PageControlTools._inputSyncRequestId` 管理，语法检查返回后须核对原模式和子屏幕。Worker 传回错误名称、消息和堆栈，提交逻辑通过 `error.name === 'ExpressionSyntaxError'` 识别语法错误。模式切换与 `cancelPrint()` 会作废当前提交。各状态的结果见[编辑区提交](./ui_and_interaction.md#编辑区提交到子屏幕)。
