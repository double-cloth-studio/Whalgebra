# Whalgebra

<div align="center">
  <img src="./assets/images/icons/logo.png" alt="Whalgebra Logo" width="128" height="128" />
  <h3>基于原生 Web 技术的代数计算工具</h3>
</div>

**Whalgebra**（前身 D-Calculator）是一个基于原生 Web 技术栈构建的代数计算器。其在浏览器本地完成计算，支持高精度十进制数、复数、表达式、自定义函数、统计回归、函数数表，以及四次及以下实系数多项式分析。计算器无外部运行时依赖，单文件版可离线使用。

## 使用与本地启动

- [在线计算器](https://double-cloth-studio.github.io/Whalgebra/)
- 离线使用：下载仓库中的 [Whalgebra.html](./dist/Whalgebra.html)，用现代浏览器打开。
- 平台安装包：参见 [Releases](https://github.com/double-cloth-studio/Whalgebra/releases)。

开发工具和测试兼容 **Node.js 20+**，推荐 Node.js 26 LTS。仓库没有 npm 依赖，无需运行 `npm install`。

```powershell
git clone https://github.com/double-cloth-studio/Whalgebra.git
cd Whalgebra
npm start
```

访问终端显示的地址。服务默认仅监听 `127.0.0.1`，从 `8000` 开始查找可用端口。

```powershell
npm start -- --open   # 启动并打开工作台
npm start -- --lan    # 向局域网提供静态预览，工具 API 仅在本机模式启用
npm start -- --log    # 输出 HTTP 访问日志
npm test              # 运行 Node 回归、JSON 计算用例及发行版一致性检查
npm run test:dist     # 仅在系统临时目录拆分比对，保持 src 和 dist 不变
npm run benchmark     # 测量服务启动、堆内存和字体重复传输
```

工作台的“当前发行版”入口打开单文件计算器。可在同一服务下访问 `/src/` 预览 Pages 部署版，或从工作台进入测试控制台、逆向构建和 SVG 压缩页面。

## 系统架构

计算器可以离线运行。GitHub Pages 只托管静态文件，表达式、统计样本与计算结果均在浏览器内处理。Node 服务只在开发时使用。

```mermaid
flowchart TB
    subgraph Local["本地开发"]
        Portal["工作台与工具页"] -->|"同源 JSON"| API["Node 工具 API"]
        CLI["命令行"] --> Tools["逆向构建 · SVG 压缩"]
        API --> Tools
        Server["Node 静态服务"] -->|"页面与资源"| Portal
        Tools -->|"SVG 经内置 SVGO 处理"| Icons["tmp 下的 CSS 和 SVG"]
    end
    Single["dist/Whalgebra.html"] -->|"逆向构建输入"| Tools
    Tools -->|"预览或授权同步"| Preview["临时预览目录或 src/"]
    Preview -->|"仅发布 src/"| Pages["GitHub Pages"]
    subgraph Browser["浏览器"]
        UI["计算器界面"] -->|"任务与配置"| Worker["WorkerTools 与 Web Worker"]
        Worker -->|"结果或错误"| UI
        UI <-->|"界面状态"| Storage["localStorage"]
        Worker --> Math["MathPlus 与分析工具"]
    end
    Pages -->|"静态资源"| UI
    Single -->|"离线打开或本地预览"| UI
    Server -->|"本地预览 src/"| UI
    Cases["JSON 测试用例"] --> Console["浏览器测试控制台"]
    Console -->|"iframe 加载单文件"| Worker
    Cases --> Node["Node 测试 · vm"]
    Single -->|"提取配置与计算脚本"| Node
```

## 计算示例

以下代码可在计算器页面的开发者控制台运行；根目录工作台不加载计算核心。

```javascript
const { result } = await WorkerTools.exec("2^10 + 24");
console.log(result); // "1048"

const complex = await WorkerTools.exec("sqrt(-1)", { printMode: "algebra" });
console.log(complex.result); // "[i]"

const custom = await WorkerTools.exec("f(3)", { f: "[x]^2+1" });
console.log(custom.result); // "10"
```

表达式中的常数和变量使用 `[pi]`、`[e]`、`[i]`、`[x]`；三角函数默认采用弧度，例如 `sin(30[degree])` 得到 `0.5`。计算与输出精度均按**有效数字位数**计，当前全局计算精度上限为 220 位；界面提供普通精度（36 位计算、12 位输出）和高精度（220 位计算、100 位输出）两档。

输入态下，`Enter` 执行计算，`Backspace` / `Delete` 删除左右词元，方向键移动光标，`Alt+e` / `Alt+i` / `Alt+x` 输入对应常数或变量。`Escape` 优先关闭遮罩或当前浮层，每次关闭一层；没有这些浮层时，在结果页返回输入，在计算中取消。完整规则见[界面与交互](./docs/ui_and_interaction.md)。

## 目录与开发约定

| 路径 | 用途 |
| --- | --- |
| `index.html` | 本地工作台 |
| `dist/Whalgebra.html` | 单文件计算器，浏览器测试和 Node 计算测试的核心来源 |
| `src/` | 从单文件拆出的 HTML、CSS、JS，也是 GitHub Pages 部署目录 |
| `assets/` | SVG 字形、图标、工具页共享 UI 和内置 SVGO 库 |
| `tools/` | 本地服务器、逆向构建与 SVG 处理工具 |
| `test/` | Node 测试、浏览器控制台与 JSON 用例 |
| `docs/` | 计算接口与实现说明 |

外围维护直接运行 `npm test`。逆向构建的默认目标是 `src/`，确认覆盖会替换整个目录。手动预览时显式指定专用子目录，例如 `npm run reverse-build -- --out tmp/reverse-preview`。详见[开发与部署](./docs/toolchain_and_testing.md)和[项目开发规范](./AGENTS.md)。

## 文档

- [文档导航](./docs/README.md)：按任务查找 API 和实现说明。
- [MathPlus 函数说明](./docs/mathplus_functions.md)：逐项查阅计算原理、用法与示例。
- [工具使用](./tools/README.md)：命令参数、输出目录和 Web API 限制。
- [测试维护](./test/README.md)：测试覆盖、用例格式和配置优先级。

项目由 Double-Cloth 维护，联系邮箱：[Double-Cloth@outlook.com](mailto:Double-Cloth@outlook.com)。
