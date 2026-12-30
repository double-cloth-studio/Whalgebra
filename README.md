<div align="center">
  <img src="./assets/images/icons/logo.png" alt="Whalgebra Logo" width="128" height="128" />
  <h1>Whalgebra</h1>
  <p>在浏览器中运行的高精度代数计算器</p>
  <p>
    <a href="https://double-cloth-studio.github.io/Whalgebra/"><strong>在线使用</strong></a> ·
    <a href="https://github.com/double-cloth-studio/Whalgebra/releases">下载安装包</a> ·
    <a href="#主页模式">主页模式</a> ·
    <a href="#计算示例">计算示例</a> ·
    <a href="#常用命令">常用命令</a> ·
    <a href="./docs/README.md">开发文档</a>
  </p>
</div>

Whalgebra 支持实数与复数运算、函数求值、多项式分析和统计回归。所有计算都在浏览器本地完成，表达式和样本数据无需上传。

## 使用方式

| 平台 | 入口 | 运行条件 |
| --- | --- | --- |
| 网页版 | [在线计算器](https://double-cloth-studio.github.io/Whalgebra/) | GitHub Pages 直接提供 [src/](./src/) 中的计算器 |
| 离线版 | [Whalgebra.html](./dist/Whalgebra.html) | 原始 HTML 文件包含计算引擎、字体和图标，可在现代浏览器中独立运行 |
| Windows x64 | [GitHub Releases](https://github.com/double-cloth-studio/Whalgebra/releases) | EXE 安装包 |
| Android 手机 | [GitHub Releases](https://github.com/double-cloth-studio/Whalgebra/releases) | APK 安装包，其他手机可使用网页版 |

网页版和离线版均无需 Node.js。下文的计算示例与 API 适用于这两种入口。

## 主页模式

[仓库主页](./index.html)支持双模式和仅发布两种启动方式。**`npm start` 默认进入开发模式，`npm start -- --release` 只提供发布模式。**

| 模式 | 双模式下的地址 | 可用功能 |
| --- | --- | --- |
| 开发模式（Development） | `/` 或 `/#development` | 单文件计算器、[测试控制台](./test/README.md#浏览器测试控制台)、[逆向构建](./tools/README.md#逆向构建)、[SVG 压缩](./tools/README.md#svg-压缩) |
| 发布模式（Release） | `/#release` | 打开[网页版](./src/index.html)、下载 Windows x64 和 Android 安装包 |

仅发布时，`/` 直接显示发布页，右上角提供 GitHub 仓库和全部发行版本的链接。模式切换、测试页和工具 API 均不可用，`#development` 无法开启开发模式。[部署范围](./docs/toolchain_and_testing.md#部署范围)说明了本地服务和 GitHub Pages 的区别。

各入口独立显示实际版本。计算器版本来自对应 HTML 的版本标记，安装包版本来自文件名。无法读取的版本不显示。缺少本地安装包时，对应链接标注 GitHub 并指向项目发布页。详情见[版本与下载](./tools/README.md#版本与下载)。

手机可通过 `npm start -- --release --lan` 提供的局域网地址访问发布页。直接打开根目录的 `index.html` 时，安装包入口指向 GitHub，测试和写入工具不可用。

## 主要功能

| 功能 | 说明 |
| --- | --- |
| 科学计算 | 支持高精度十进制运算、三角函数、对数、阶乘等 |
| 复数运算 | 在代数式和极坐标之间转换，求复数的 n 次方根 |
| 函数与数表 | 定义函数 `f` 和 `g`，按指定区间和步长生成数表，逐行比较函数值 |
| 多项式分析 | 分析四次及以下的实系数多项式，求实根和复根，查看极值点、单调区间和值域 |
| 统计与回归 | 计算均值、标准差和相关系数，按决定系数 R² 比较线性、二次、指数等七种回归模型 |

设置面板可以切换计算模式、复数显示形式和精度。精度以**有效数字**计。普通档计算 36 位，最多显示 12 位。高精度档计算 220 位，最多显示 100 位。输入时的实时预览始终使用普通档，按 `Enter` 或屏幕上的 `EXE` 查看所选精度的正式结果。

## 计算示例

| 场景 | 输入与设置 | 结果 |
| --- | --- | --- |
| 表达式 | 普通档，`1/7` | `0.142857142857` |
| 复数 | 代数形式，`sqrt(-4)` | `2i` |
| 函数数表 | f(x) = x² + 1，g 留空，起点 `-1`、终点 `1`、步长 `1` | x 为 `-1, 0, 1`，f(x) 为 `2, 1, 2` |
| 多项式 | 降幂系数 `0, 0, 1, 0, -1` | 实根 `-1` 和 `1`，最低点 `(0, -1)` |

`Enter` 或 `EXE` 提交当前字段，输入提示下执行计算或进入范围设置。`Escape` 关闭浮层、返回输入或取消计算。详见[分栏输入与计算](./docs/ui_and_interaction.md#分栏输入与计算)和[键盘操作](./docs/ui_and_interaction.md#键盘行为)。

浏览器本地保存已提交的数据、设置和当前输入。刷新后，其他位置未提交的草稿不会恢复。详见[输入与恢复](./docs/ui_and_interaction.md#主输入区缓存)。

### JavaScript 调用

以下示例适用于**计算器页面**的浏览器开发者控制台。主页的两种模式均不加载 `WorkerTools`。

```javascript
const sine = await WorkerTools.exec("sin(30[degree])");
console.log(sine.result); // "0.5"

const root = await WorkerTools.exec("sqrt(-1)", { printMode: "algebra" });
console.log(root.result); // "[i]"

const value = await WorkerTools.exec("f(3)", { f: "[x]^2+1" });
console.log(value.result); // "10"
```

三角函数默认使用弧度。第一个示例中的 `30[degree]` 表示 30°。方括号是接口的词元写法。使用实体键盘时，可用 `Alt+e`、`Alt+i` 和 `Alt+x` 分别输入 `[e]`、`[i]` 和 `[x]`。更多例子见[表达式写法](./docs/math_engine_and_constructors.md#容易混淆的写法)。

## 本地开发

本地服务与测试需要 **Node.js 20 或更高版本**，无需安装 npm 依赖。本地安装包由 Git LFS 管理。

```sh
git clone https://github.com/double-cloth-studio/Whalgebra.git
cd Whalgebra
npm start
```

服务默认监听 `127.0.0.1`，起始端口为 `8000`，实际地址见终端输出。`Ctrl+C` 停止服务。

| 本地路径 | 用途 |
| --- | --- |
| `/` | [开发与发布主页](#主页模式) |
| `/api/releases` | 只读版本信息与可下载的本地安装包文件名 |
| `/dist/Whalgebra.html` | 「当前发行版」，运行单文件计算器 |
| `/src/` | 预览要部署到 GitHub Pages 的拆分版本 |
| `/test/web/` | 在浏览器中运行[计算测试集](./test/README.md#浏览器测试控制台) |

### 常用命令

命令的工作目录为仓库根目录。测试和基准测量可独立运行。

| 命令 | 用途 |
| --- | --- |
| `npm start` | 本机双模式，默认开发模式 |
| `npm start -- --release` | 本机仅发布，提供网页版与安装包下载 |
| `npm start -- --release --lan` | 监听所有 IPv4 网络接口，仅提供发布内容 |
| `npm start -- --open` | 启动服务并自动打开浏览器 |
| `npm start -- --port 8080` | 从端口 `8080` 开始查找可用端口 |
| `npm start -- --log` | 启动服务并记录 HTTP 访问日志 |
| `npm start -- --lan` | 局域网双模式，保留浏览器测试，禁用工具 API |
| `npm test` | 运行 Node 回归测试、计算用例和发行版一致性检查 |
| `npm run test:dist` | 在系统临时目录拆分单文件，与 `src/` 逐文件比对 |
| `npm run benchmark` | 测量服务启动耗时、堆内存占用和字体重复请求的传输量 |
| `npm run reverse-build -- --out tmp/reverse-preview` | 将单文件拆分到独立的预览目录 |
| `npm run compress-svg` | 压缩 `tmp/input/` 下的 SVG，生成优化后的 SVG 和图标样式表 |

> 逆向构建默认输出到 `src/`，覆盖会**替换整个目录**。`npm run test:dist` 仅做一致性检查。各工具的路径和覆盖规则见[工具手册](./tools/README.md)。

## 系统架构

计算器使用原生 HTML、CSS 和 JavaScript。离线版可以直接打开，在线版由同一份 HTML 拆分到 `src/` 后部署到 GitHub Pages。

![单文件版和 GitHub Pages 版共用浏览器界面。主线程读写 localStorage，通过 WorkerTools 向 Web Worker 发送任务并接收结果。](./docs/architecture.svg)

主线程负责输入和结果展示，并将界面状态保存在 `localStorage`。计算任务由 [`WorkerTools`](./docs/architecture_and_worker.md) 异步交给 Web Worker 执行，计算期间界面仍能响应操作。

Node.js 仅用于本地开发、资源处理和测试。`index.html` 是开发与发布主页，`tools/` 提供本地服务和命令行工具，`assets/` 存放共享界面资源。浏览器和 Node 测试共用 `test/cases/` 下的计算用例。

## 项目文档

| 主题 | 文档 |
| --- | --- |
| 计算接口 | [选择计算入口](./docs/README.md#选择计算入口) · [表达式与数值类型](./docs/math_engine_and_constructors.md) · [MathPlus 函数](./docs/mathplus_functions.md) · [数学分析工具](./docs/advanced_analysis_tools.md) |
| 精度与结果 | [配置与公共工具](./docs/configuration_and_utilities.md) · [导出回归方程](./docs/advanced_analysis_tools.md#导出回归方程) |
| 浏览器运行机制 | [Worker 与任务管理](./docs/architecture_and_worker.md) · [界面与交互](./docs/ui_and_interaction.md) |
| 开发与维护 | [开发、测试与部署](./docs/toolchain_and_testing.md) · [工具手册](./tools/README.md) · [测试手册](./test/README.md) · [项目开发规范](./AGENTS.md) |

## 许可证与维护

Whalgebra采用 [MIT 许可证](./LICENSE)，由 [Double-Cloth](mailto:Double-Cloth@outlook.com) 维护。
