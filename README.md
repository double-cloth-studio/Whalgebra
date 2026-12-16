<div align="center">
  <img src="./assets/images/icons/logo.png" alt="Whalgebra Logo" width="128" height="128" />
  <h1>Whalgebra</h1>
  <p>在浏览器中运行的高精度代数计算器</p>
  <p>
    <a href="https://double-cloth-studio.github.io/Whalgebra/"><strong>在线使用</strong></a> ·
    <a href="https://github.com/double-cloth-studio/Whalgebra/releases">下载安装包</a> ·
    <a href="#计算示例">计算示例</a> ·
    <a href="#常用命令">常用命令</a> ·
    <a href="./docs/README.md">开发文档</a>
  </p>
</div>

Whalgebra 支持实数与复数运算、函数求值、多项式分析和统计回归。所有计算都在浏览器本地完成，表达式和样本数据无需上传。

## 选择使用方式

| 使用方式 | 入口 | 说明 |
| --- | --- | --- |
| 在线 | [打开计算器](https://double-cloth-studio.github.io/Whalgebra/) | GitHub Pages 部署 [src/](./src/)，直接进入计算器 |
| 离线 | [Whalgebra.html](./dist/Whalgebra.html) | 在 GitHub 文件页下载原始文件，用现代浏览器打开。计算引擎、字体和图标都在这个文件里 |
| Windows x64 / Android | [下载安装包](https://github.com/double-cloth-studio/Whalgebra/releases) | 按平台和版本选择安装包 |

仓库中的单文件和拆分源码均为 **v3.1.4**，[dist/](./dist/) 中现有的安装包为 **v3.1.3**。下文的计算示例以网页版为准。在线和离线计算都无需 Node.js。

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

在表达式模式下输入 `1/7`，按 `Enter`。普通档得到 `0.142857142857`。按 `Escape` 返回输入区，也可以在计算过程中取消任务。

要查看函数 f(x) = x² + 1 的数表，可从设置面板切换到函数数表模式。

1. 选中 `f(x)`，用 `Alt+x` 输入变量，再输入 `^2+1`，按 `Enter` 提交。
2. 留空 `g(x)`，再按一次 `Enter` 进入范围设置。依次输入起点 `-1`、终点 `1`、步长 `1`，每项按 `Enter` 提交。
3. 在输入提示出现后按 `Enter` 查看结果。对应的三个函数值是 `2`、`1`、`2`。

其他模式的操作见[分栏输入与计算](./docs/ui_and_interaction.md#分栏输入与计算)和[键盘操作](./docs/ui_and_interaction.md#键盘行为)。

浏览器会在本地保存已提交的数据、设置和当前输入。刷新后，其他位置未提交的草稿会丢失。重要数据请另行保存，详见[输入与恢复](./docs/ui_and_interaction.md#主输入区缓存发行版)。

### JavaScript 调用

要通过 JavaScript 调用计算引擎，请在**计算器页面**打开浏览器开发者控制台，运行以下示例。本地工作台首页不加载 `WorkerTools`。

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

请准备好 Git 和 **Node.js 20 或更高版本**。克隆仓库后可直接启动工作台，无需运行 `npm install`。

```sh
git clone https://github.com/double-cloth-studio/Whalgebra.git
cd Whalgebra
npm start
```

打开终端显示的地址即可进入工作台。服务默认监听 `127.0.0.1`，从端口 `8000` 开始查找可用端口。按 `Ctrl+C` 停止服务。

| 本地路径 | 用途 |
| --- | --- |
| `/` | 工作台，提供发行版、测试控制台和两个资源工具的入口 |
| `/dist/Whalgebra.html` | 「当前发行版」，运行单文件计算器 |
| `/src/` | 预览要部署到 GitHub Pages 的拆分版本 |
| `/test/web/` | 在浏览器中运行[计算测试集](./test/README.md#浏览器测试控制台) |

### 常用命令

在项目根目录执行以下命令。测试和基准测量可以独立运行，无需先启动工作台。

| 命令 | 用途 |
| --- | --- |
| `npm start` | 启动本地工作台 |
| `npm start -- --open` | 启动服务并自动打开浏览器 |
| `npm start -- --port 8080` | 从端口 `8080` 开始查找可用端口 |
| `npm start -- --log` | 启动服务并记录 HTTP 访问日志 |
| `npm start -- --lan` | 开放局域网静态预览，同时禁用工具 API |
| `npm test` | 运行 Node 回归测试、计算用例和发行版一致性检查 |
| `npm run test:dist` | 在系统临时目录拆分单文件，与 `src/` 逐文件比对 |
| `npm run benchmark` | 测量服务启动耗时、堆内存占用和字体重复请求的传输量 |
| `npm run reverse-build -- --out tmp/reverse-preview` | 将单文件拆分到独立的预览目录 |
| `npm run compress-svg` | 压缩 `tmp/input/` 下的 SVG，生成优化后的 SVG 和图标样式表 |

> 逆向构建时，若省略 `--out`，工具默认输出到 `src/`。确认覆盖后会**替换整个目录**。如只需检查一致性，请运行 `npm run test:dist`。各工具的输出路径和覆盖规则见[工具手册](./tools/README.md)。

## 系统架构

计算器使用原生 HTML、CSS 和 JavaScript。离线版可以直接打开，在线版由同一份 HTML 拆分到 `src/` 后部署到 GitHub Pages。

![单文件版和 GitHub Pages 版共用浏览器界面。主线程读写 localStorage，通过 WorkerTools 向 Web Worker 发送任务并接收结果。](./docs/architecture.svg)

主线程负责输入和结果展示，并将界面状态保存在 `localStorage`。计算任务由 [`WorkerTools`](./docs/architecture_and_worker.md) 异步交给 Web Worker 执行，计算期间界面仍能响应操作。

Node.js 仅用于本地开发、资源处理和测试。`index.html` 是工作台入口，`tools/` 提供本地服务和命令行工具，`assets/` 存放共享界面资源。浏览器和 Node 测试共用 `test/cases/` 下的计算用例。

## 项目文档

| 主题 | 文档 |
| --- | --- |
| 计算接口 | [选择计算入口](./docs/README.md#选择计算入口) · [表达式与数值类型](./docs/math_engine_and_constructors.md) · [MathPlus 函数](./docs/mathplus_functions.md) · [数学分析工具](./docs/advanced_analysis_tools.md) |
| 精度与结果 | [配置与公共工具](./docs/configuration_and_utilities.md) · [导出回归方程](./docs/advanced_analysis_tools.md#导出回归方程) |
| 浏览器运行机制 | [Worker 与任务管理](./docs/architecture_and_worker.md) · [界面与交互](./docs/ui_and_interaction.md) |
| 开发与维护 | [开发、测试与部署](./docs/toolchain_and_testing.md) · [工具手册](./tools/README.md) · [测试手册](./test/README.md) · [项目开发规范](./AGENTS.md) |

## 许可证与维护

Whalgebra（原名 D-Calculator）采用 [MIT 许可证](./LICENSE)，由 [Double-Cloth](mailto:Double-Cloth@outlook.com) 维护。
