# Whalgebra

[**在线计算**](https://double-cloth-studio.github.io/Whalgebra/src/) · [发布主页](https://double-cloth-studio.github.io/Whalgebra/) · [下载安装包](https://github.com/double-cloth-studio/Whalgebra/releases) · [计算接口](#javascript-计算接口) · [运维命令](#本地开发与运维) · [HTTP 接口](#本地-http-接口) · [开发文档](./docs/README.md)

Whalgebra 是一款可离线使用的高精度代数计算器，支持实数与复数运算、函数数表、四次及以下实系数多项式分析和七种回归模型。计算由浏览器本地的 Web Worker 完成，表达式和样本数据无需上传。

<p align="center">
  <img src="./docs/whalgebra.png" width="640" alt="Whalgebra 的函数键盘与数字键盘并排展开，sin(30°) + sqrt(−4) 的实时结果为 0.5 + 2i" />
</p>

## 使用方式

- **网页**　从[发布主页](https://double-cloth-studio.github.io/Whalgebra/)选择 **Open web app**，也可以直接收藏[计算器](https://double-cloth-studio.github.io/Whalgebra/src/)。
- **离线**　下载 [Whalgebra.html](./dist/Whalgebra.html) 的原始文件，用浏览器打开。计算引擎、字体和图标都在这个文件里。
- **安装应用**　从 [GitHub Releases](https://github.com/double-cloth-studio/Whalgebra/releases) 选择 Windows x64 的 `.exe` 或 Android 的 `.apk`。其他平台可使用网页版。

### 计算示例

要算出截图中的 **0.5 + 2i**，可以按以下步骤操作。

1. 在左上角菜单选择「表达式计算」，将非实数输出形式设为「代数式」。
2. 输入 `sin(30`，点左侧键盘的 `°`，再输入 `)+sqrt(-4)`。窄屏下先点「三角学」即可找到 `°`。省略度数符号时，三角函数按弧度计算。
3. 按 `Enter` 或点 `EXE` 查看正式结果，按 `Escape` 返回输入区。

在分栏模式下，每填完一个字段就按 `Enter` 或 `EXE` 提交。所有字段填好后，在输入提示下再按一次，进入下一屏或查看结果。

| 左上角菜单 | 试一试 | 可以看到 |
| --- | --- | --- |
| 表达式计算 | 普通精度下输入 `1/7` | `0.142857142857` |
| 复变根式函数 | 被开方数填 `-4`，次数填 `2` | 两个平方根 `2i` 和 `-2i` |
| 多项式函数 | 从四次项到常数项依次填 `0, 0, 1, 0, -1` | x² − 1 的根为 `-1`、`1`，最低点为 `(0, -1)` |
| 自定义函数与数表 | 定义 f(x) = x² + 1，g 留空。起点 `-1`、终点 `1`、步长 `1` | 三个函数值依次为 `2, 1, 2` |
| 统计计算 | X 列填 `1, 2, 3`，Y 列填 `2, 4, 6` | 线性回归方程为 y = 2x，R² = 1 |

**精度按有效数字计算。** 普通模式计算 36 位，最多显示 12 位。打开菜单中的「高精度计算模式」后，计算 220 位，最多显示 100 位。实时预览始终用普通精度，按 `EXE` 或 `Enter` 才会按所选精度计算。

实体键盘用 `Alt+x` 输入变量 x，`Alt+i` 输入虚数单位，`Escape` 可关闭浮层或取消计算。浏览器保存设置、已提交的数据和当前输入。刷新前请先提交其他字段的草稿。详见[键盘操作](./docs/ui_and_interaction.md#键盘行为)和[输入恢复](./docs/ui_and_interaction.md#主输入区缓存)。

## JavaScript 计算接口

在**网页版或离线计算器**的浏览器开发者控制台运行以下示例，无需启动 Node.js 服务。发布主页和开发主页都不加载计算引擎。

### 表达式求值

```javascript
const answer = await WorkerTools.exec("sin(30[degree])+sqrt(-4)", {
    printMode: "algebra"
});
console.log(answer.result); // "0.5+2[i]"
console.log(answer.expr);   // "sin(30[degree])+sqrt(-4)"

const fraction = await WorkerTools.exec("1/7", { calcAcc: 60, outputAcc: 8 });
console.log(fraction.result); // "0.14285714"
```

`WorkerTools.exec` 返回 Promise。默认的 `result` 是显示字符串，`expr` 是规范化表达式。接口用 `[degree]`、`[i]`、`[x]` 分别表示度数符号、虚数单位和变量。`calcAcc`、`outputAcc`、`printMode` 只影响本次调用。

### 用回归方程生成数表

对上表的三组样本做线性回归，再用导出的方程求 x = 4 时的值。

```javascript
const fit = await WorkerTools.statisticsCalc(
    [1, 2, 3], [2, 4, 6], { includeExportEquation: true }
);
console.log(fit.linear.R2); // "1"

const table = await WorkerTools.valueList(fit.linear.exportEquation, "", 1, 1, 4);
console.log(table.varList); // ["1", "2", "3", "4"]
console.log(table.f);       // ["2", "4", "6", "8"]
```

`valueList(f, g, start, step, end)` 的顺序是**起点、步长、终点**，界面把步长放在最后。继续计算时用 [`exportEquation`](./docs/advanced_analysis_tools.md#导出回归方程)，它通常比界面显示的方程保留更多有效数字。

### 其他常用调用

| 任务 | 调用 | 读取结果 |
| --- | --- | --- |
| 代入自定义函数 | `await WorkerTools.exec("f(3)", { f: "[x]^2+1" })` | `result` 为 `"10"` |
| 求多项式的根 | `await WorkerTools.powerFunctionAnalysis([0, 0, 1, 0, -1])` | `roots` 为 `["-1", "1"]` |
| 求两个平方根 | `await WorkerTools.radicalFunctionAnalysis(-4, 2)` | 代数式下 `numericalResults` 为 `["2[i]", "-2[i]"]` |
| 同步代入变量 | `MathPlus.calc("2[x]+1", { unknown: 3 })[0].toString()` | `"7"` |

更多用法见[选择计算入口](./docs/README.md#选择计算入口)、[表达式语法](./docs/math_engine_and_constructors.md#常用语法与静态方法)、[分析结果字段](./docs/advanced_analysis_tools.md)和[取消与异常处理](./docs/architecture_and_worker.md#超时取消与恢复)。

## 本地开发与运维

本地服务、测试和资源工具需要 **Node.js 20+**，无需安装 npm 依赖。

```sh
git clone https://github.com/double-cloth-studio/Whalgebra.git
cd Whalgebra
npm start
```

服务默认监听 `127.0.0.1`，从端口 `8000` 开始查找可用端口。打开终端显示的地址，按 `Ctrl+C` 停止服务。

### 主页模式

`npm start` 默认提供开发和发布两种模式。访问 `/#release` 只切换当前页面。要限制整个服务的访问范围，启动时加 `--release`。

| 启动命令 | 开放范围 |
| --- | --- |
| `npm start` | 本机双模式。`/` 或 `/#development` 提供单文件计算器、[测试控制台](./test/README.md#浏览器测试控制台)和资源工具，`/#release` 提供网页版和下载 |
| `npm start -- --release` | 本机仅发布。根地址显示 Release，`#development` 无效，测试、工具和单文件版不可访问 |
| `npm start -- --release --lan` | 在所有 IPv4 网络接口提供仅发布主页，手机可使用终端显示的局域网地址 |
| `npm start -- --lan` | 局域网双模式，保留浏览器测试，禁用工具 API |

### 常用命令

在仓库根目录执行。双模式服务下可直接访问 `/dist/Whalgebra.html` 测试单文件、`/src/` 测试网页版，或在 `/test/web/` 运行真实 Worker 测试。

| 任务 | 命令 | 说明 |
| --- | --- | --- |
| 调试服务 | `npm start -- --port 8080 --open --log` | 从 8080 开始查找端口，打开浏览器并记录请求。用 `--port 0` 让系统分配端口 |
| 预览计算器 | `npm start -- --dir src` | 根地址直接打开网页版 |
| 运行回归 | `npm test` | 运行 Node 专项、计算用例和发行版一致性检查 |
| 核对发行版 | `npm run test:dist` | 在系统临时目录拆分单文件，逐文件比对 `src/` |
| 测量性能 | `npm run benchmark` | 查看服务启动耗时、堆内存和字体重复请求的传输量 |
| 拆分单文件 | `npm run reverse-build -- --out tmp/reverse-preview` | 将 HTML、CSS 和 JavaScript 写入独立预览目录 |
| 压缩图标 | `npm run compress-svg` | 读取 `tmp/input/` 下的 SVG，生成 `tmp/output-svg/` 和 `tmp/output-css/icons.css` |
| 生成 Pages 站点 | `npm run build:pages` | 在 `tmp/pages/` 生成仅发布主页与网页版，已有目录默认保留 |
| 预览 Pages | `npm start -- --release --dir tmp/pages` | 检查静态首页、网页版入口与 GitHub 下载链接 |

> **写入前请检查输出目录。** 逆向构建省略 `--out` 时默认写入 `src/`，确认覆盖会替换整个目录。SVG 压缩成功后也会整体替换两处输出目录。详见[工具手册](./tools/README.md)。

[GitHub Pages](./docs/toolchain_and_testing.md#部署范围) 只发布静态文件。站点根地址是 Release 主页，计算器位于 `/Whalgebra/src/`。推送相关改动到 `main` 或手动运行[部署工作流](./.github/workflows/deploy.yml)会触发验证、构建和部署。

## 本地 HTTP 接口

以下示例假设在项目根目录执行了 `npm start`，端口为 `8000`。如果终端显示其他端口，请替换示例中的端口。GitHub Pages 不提供这些接口。

| 请求 | 用途 | 参数或响应 |
| --- | --- | --- |
| `GET /api/releases` | 查询版本和安装包 | `development`、`web`、`standalone` 和 `installers`。仅发布服务也支持 |
| `GET /api/tools/status` | 检查本机工具服务 | 成功返回 `{"ok":true}` |
| `POST /api/tools/reverse-build` | 拆分单文件 | `inputFile`、`outputDir`、`noDedent`、`force` |
| `POST /api/tools/svg-compressor` | 压缩 SVG | `inputDir`、`outputDir`、`tempDir` 都须位于项目 `tmp/` 内 |

```sh
curl http://127.0.0.1:8000/api/releases
curl http://127.0.0.1:8000/api/tools/status
curl -H 'Content-Type: application/json' -d '{"outputDir":"tmp/api-preview","force":false}' \
  http://127.0.0.1:8000/api/tools/reverse-build
```

- **下载文件**　读取 `installers.windows.name` 或 `installers.android.name`，再请求 `/dist/<name>`。本地安装包由 Git LFS 管理。缺失文件或只有 LFS 指针时，响应会省略该平台，主页引导用户去 GitHub Releases。
- **调用工具**　`/api/tools/*` 仅在本机双模式下可用。局域网双模式返回 `403`，仅发布服务返回 `404`。浏览器请求须同源，POST 使用不超过 1 MiB 的 JSON 对象。
- **处理响应**　POST 成功时读取 `result` 和 `logs`，失败时检查 `code` 与 `error`。收到 `409 OUTPUT_EXISTS` 时请检查已有目录或换用新路径。超时后先检查输出，避免重复写入。

完整参数见[版本与下载](./tools/README.md#版本与下载)、[工具 API 与错误码](./tools/README.md#web-工具-api)和[在 Node 脚本中调用](./tools/README.md#在-node-脚本中调用)。

## 项目文档

[开发文档索引](./docs/README.md) · [MathPlus 函数](./docs/mathplus_functions.md) · [精度设置](./docs/configuration_and_utilities.md#精度设置的作用范围) · [测试手册](./test/README.md) · [项目开发规范](./AGENTS.md)

Whalgebra 采用 [MIT 许可证](./LICENSE)，由 [Double-Cloth](mailto:Double-Cloth@outlook.com) 维护。
