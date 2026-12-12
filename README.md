<div align="center">
  <img src="./assets/images/icons/logo.png" alt="Whalgebra Logo" width="128" height="128" />
  <h1>Whalgebra</h1>
  <p>在浏览器中运行的高精度代数计算器</p>
  <p>
    <a href="https://double-cloth-studio.github.io/Whalgebra/"><strong>在线使用</strong></a> ·
    <a href="https://github.com/double-cloth-studio/Whalgebra/releases">下载安装包</a> ·
    <a href="#常用命令">常用命令</a> ·
    <a href="./docs/README.md">开发文档</a>
  </p>
</div>

Whalgebra 支持实数与复数运算、函数求值、多项式分析和统计回归。所有计算都在浏览器本地完成，表达式和样本数据无需上传。

如需**离线使用**，下载 [Whalgebra.html](./dist/Whalgebra.html) 并用现代浏览器打开即可。单个 HTML 文件已包含计算引擎和全部界面资源，无需安装依赖或启动服务。

## 主要功能

| 功能 | 说明 |
| --- | --- |
| 科学计算 | 支持高精度十进制运算、三角函数、对数、阶乘等 |
| 复数运算 | 在代数式和极坐标之间转换，求复数的 n 次方根 |
| 函数与数表 | 定义函数 `f` 和 `g`，按指定区间和步长生成数表，逐行比较函数值 |
| 多项式分析 | 分析四次及以下的实系数多项式，求实根和复根，查看极值点、单调区间和值域 |
| 统计与回归 | 计算均值、标准差和相关系数，按决定系数 R² 比较线性、二次、指数等七种回归模型 |

计算精度和显示精度均以**有效数字**计。普通模式采用 36 位计算精度，最多显示 12 位。高精度模式采用 220 位计算精度，最多显示 100 位。

## 计算示例

在表达式模式下输入 `1/7`，按 `Enter` 执行计算。普通精度下，结果为 `0.142857142857`。按 `Escape` 返回输入区，或在计算过程中取消任务。更多快捷键见[键盘操作](./docs/ui_and_interaction.md#键盘行为)。

要通过 JavaScript 调用计算引擎，请在**计算器页面**打开浏览器开发者控制台，运行以下示例。本地工作台首页不加载 `WorkerTools`。

```javascript
const sine = await WorkerTools.exec("sin(30[degree])");
console.log(sine.result); // "0.5"

const root = await WorkerTools.exec("sqrt(-1)", { printMode: "algebra" });
console.log(root.result); // "[i]"

const value = await WorkerTools.exec("f(3)", { f: "[x]^2+1" });
console.log(value.result); // "10"
```

三角函数默认使用弧度。第一个示例中的 `30[degree]` 表示 30°。表达式中的常数和变量用方括号标记，例如 `[pi]`、`[e]`、`[i]` 和 `[x]`。

## 本地开发

请准备好 Git 和 **Node.js 20 或更高版本**。克隆仓库后可直接启动工作台，无需运行 `npm install`。

```sh
git clone https://github.com/double-cloth-studio/Whalgebra.git
cd Whalgebra
npm start
```

打开终端显示的地址即可进入工作台。服务默认监听 `127.0.0.1`，从端口 `8000` 开始查找可用端口。按 `Ctrl+C` 停止服务。

- 选择「当前发行版」，打开单文件计算器。
- 访问同一地址下的 `/src/`，预览 GitHub Pages 部署版本。
- 选择「测试控制台」，通过浏览器的 Web Worker 运行计算用例。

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

计算器使用原生 HTML、CSS 和 JavaScript。单文件版和 GitHub Pages 版共用同一套计算逻辑。界面通过 `WorkerTools` 将任务交给 Web Worker，主线程负责输入和结果展示。

```mermaid
flowchart TB
    Single["dist/Whalgebra.html"] -->|离线打开| UI["计算器界面"]
    Single -->|逆向构建| Source["src/"]
    Source -->|静态部署| Pages["GitHub Pages"]
    Pages -->|在线访问| UI
    UI <-->|界面状态| Store["localStorage"]
    UI <-->|任务与结果| Bridge["WorkerTools"]
    Bridge <-->|异步消息| Worker["Web Worker · MathPlus 与分析工具"]
```

Node.js 仅用于本地开发、资源处理和测试。`index.html` 是工作台入口，`tools/` 提供本地服务和命令行工具，`assets/` 存放共享界面资源。浏览器和 Node 测试共用 `test/cases/` 下的计算用例。

## 项目文档

| 主题 | 文档 |
| --- | --- |
| 计算接口 | [表达式与数值类型](./docs/math_engine_and_constructors.md) · [MathPlus 函数](./docs/mathplus_functions.md) · [数学分析工具](./docs/advanced_analysis_tools.md) |
| 浏览器运行机制 | [Worker 与任务管理](./docs/architecture_and_worker.md) · [界面与交互](./docs/ui_and_interaction.md) |
| 开发与维护 | [开发、测试与部署](./docs/toolchain_and_testing.md) · [测试手册](./test/README.md) · [项目开发规范](./AGENTS.md) |

## 许可证与维护

Whalgebra（原名 D-Calculator）采用 [MIT 许可证](./LICENSE)，由 [Double-Cloth](mailto:Double-Cloth@outlook.com) 维护。
