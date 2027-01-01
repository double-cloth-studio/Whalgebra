# 开发、测试与部署

Whalgebra 使用原生 HTML、CSS 和 JavaScript。浏览器负责计算。开发工具和测试使用 [Node.js 20+](../package.json)，SVG 工具使用仓库内置的 SVGO，无需安装 npm 依赖。

## 日常开发

项目根目录的 `npm start` 提供[开发与发布主页](../README.md#主页模式)。默认监听回环地址，`--port 0` 使用系统分配的端口。下表为双模式服务的入口。完整参数见[本地服务器](../tools/README.md#本地服务器)。

| 本地地址 | 内容 | 可用范围 |
| --- | --- | --- |
| `/`、`/#development` | 开发模式，包含单文件计算器、测试控制台和两个资源工具 | 写入工具仅限本机服务 |
| `/#release` | 发布模式，包含网页版、Windows x64 和 Android 下载 | 本机与局域网，安装包缺失时禁用对应按钮 |
| `/api/releases` | 各 HTML 版本和可用的安装包文件名 | [只读发布信息](../tools/README.md#版本与下载)，仅项目根目录服务 |
| `/dist/Whalgebra.html` | 可独立运行的单文件 | 支持离线打开 |
| `/src/` | GitHub Pages 对应的计算器页面 | 与同源单文件共享保存的设置和输入 |
| `/test/web/` | [浏览器测试控制台](../test/README.md#浏览器测试控制台) | 使用单文件版和真实 Worker |

### 模块边界

| 模块 | 实现 | 职责 |
| --- | --- | --- |
| 主页 | [index.html](../index.html)、[portal.js](../assets/ui/scripts/portal.js)、[portal.css](../assets/ui/styles/portal.css) | 入口、模式切换、版本显示、下载与服务状态 |
| HTTP 服务 | [请求入口](../tools/server/run_server.js)、[静态文件](../tools/server/static_files.js)、[发布信息](../tools/server/releases.js)、[工具路由](../tools/server/tool_api.js)、[访问规则](../tools/server/access_policy.js) | 请求方法、主机、同源、服务目录及实际路径校验 |
| 工具 | [CLI](../tools/cli/)、[共享模块](../tools/shared/)、[工具页面](../tools/web/) | 单文件拆分、SVG 压缩、Pages 站点生成与目录发布 |
| 测试 | [执行器](../test/browser/)、[计算用例](../test/cases/)、[Node 专项](../test/node/) | 共享数值断言、浏览器行为、文件和 HTTP 回归 |
| 计算器 | [单文件](../dist/Whalgebra.html)、[拆分源码](../src/) | [界面交互](./ui_and_interaction.md)、[Worker](./architecture_and_worker.md) 和计算引擎 |

外围任务对 `dist/` 和 `src/` 只有读权限。计算器修改、计算用例与提交范围遵循[项目开发规范](../AGENTS.md)。

### 单文件与拆分源码

[逆向构建](../tools/README.md#逆向构建)的输入为 `dist/Whalgebra.html`，输出包含 `index.html`、`.nojekyll`、`css/` 和 `js/`。默认目标 `src/` 在覆盖时会**整体替换**。CLI 默认要求确认，Web 表单默认勾选 `Overwrite without asking`。使用专用输出目录的命令为 `npm run reverse-build -- --out tmp/reverse-preview`，本机预览地址为 `/tmp/reverse-preview/`。

`npm run test:dist` 的输出位于系统临时目录。它核对文件清单、入口引用及逐文件 SHA-256，不写入交付目录。

| 比对项 | 一致性规则 |
| --- | --- |
| 文本 | CRLF 与 LF 等价 |
| 本地 `script` 和 `link` | 属性顺序、引号和排版可不同，属性值和资源加载顺序须一致 |
| JavaScript | 忽略行首缩进和多余空行，允许在 `{` 后、`}` 前换行，或用换行替代逗号后的单个空格 |
| 有语义的空白 | 字符串及 Worker 模板内的空白、单行注释末尾和 `return` 与返回值之间的换行参与比对 |

## 验证范围

| 命令或入口 | 覆盖内容 |
| --- | --- |
| `node --test test/node/project_files.test.js` | 文档相对链接、标题锚点、外围页面资源、表单端点和 Pages 子路径下的发布入口 |
| `node --test test/node/server.test.js test/node/tool_ui.test.js` | 主页切换、下载与版本缺失、访问范围、工具请求和界面状态 |
| `npm test` | 全部 Node 专项、清单中的计算用例和发行版一致性 |
| [浏览器回归](../test/README.md#独立浏览器回归) | 真实 Worker、任务取消、字段导航、虚拟列表 |
| `git diff --check` | 差异中的空白错误 |

Node 使用同步计算替身和独立的 Worker 脚本环境。浏览器中的布局、按键与跨线程交互见[界面状态](./ui_and_interaction.md#交互结果)和[测试手册](../test/README.md#运行与覆盖)。

## 部署范围

**仅发布服务**使用 `npm start -- --release`，根地址提供发布页。`npm start -- --release --lan` 将相同的内容开放到所有 IPv4 网络接口。允许访问的内容限于主页及其样式、脚本、字体和图标、`src/`、平台安装包与只读发布信息。测试页、工具页、工具 API、单文件版和项目内部文件不在开放范围内。

**GitHub Pages** 的[站点根地址](https://double-cloth-studio.github.io/Whalgebra/)只显示 Release 主页。`Open web app` 和左上角的品牌链接打开[网页版计算器](https://double-cloth-studio.github.io/Whalgebra/src/)。Windows 和 Android 按钮直接下载站内 `./dist/` 下的 EXE 和 APK，文件名与仓库中的安装包一致。

用 [`npm run build:pages`](../tools/README.md#生成-pages-站点) 在本地生成相同的静态文件。生成器从根目录的 `index.html` 中移除 `<!--#local-->` 与 `<!--/local-->` 之间的工作台内容，按 `src/index.html` 的版本标记填写网页版版本。保留相对链接，让整个目录可以挂载在 `/Whalgebra/` 下。

站点包含发布主页、所需的样式、字体、图标、`src/` 和每个平台最新可用的安装包。构建时按[发布信息](../tools/README.md#版本与下载)选取安装包并填写版本，排除单文件版与其他发行文件。主页不加载本地脚本，不请求 `/api/releases` 或工具 API。即使访问 `#development` 也没有模式切换、测试页或开发工具。

| 工作流 | 触发条件 | 产物与检查 |
| --- | --- | --- |
| [CI](../.github/workflows/ci.yml) | 推送到 `main`、拉取请求、手动触发 | Ubuntu 和 Windows 上的 Node.js 20、26 均运行 `npm test`。CI 与 Pages 构建均检查 `src/`、`dist/` 的暂存、工作区和未跟踪文件。Linux 另有外围脚本语法检查 |
| [GitHub Pages](../.github/workflows/deploy.yml) | `main` 上的主页、所需资源、`src/**`、`dist/*.exe`、`dist/*.apk`、构建脚本、配置或部署工作流变化，或手动触发 | 检出 Git LFS 实体文件，用 Node.js 26 运行全量测试和站点构建。确认 EXE 和 APK 均已打包且 `src/`、`dist/` 无改动后，仅上传 `tmp/pages/` |

[Windows 与 Android 安装包](../dist/)使用 Git LFS 跟踪。站点构建只复制现有文件，仓库不包含平台安装包构建命令。

## 性能指标

| 入口 | 指标 | 口径 |
| --- | --- | --- |
| `npm run benchmark` | 服务启动毫秒数与监听时 V8 堆字节数 | 11 个独立进程的中位数，计时范围从模块导入到开始监听，不含进程创建 |
| 同一命令 | 两款中文字体的 HTTP 状态和正文字节数 | 流式统计正文字节数。首次请求为 200，携带匹配的 ETag 时为 304，正文为 0 字节。缺少 ETag 或复查不符时命令失败 |
| 浏览器控制台第 9 组 | Pow、Fact 平均耗时 | 各执行 111 次，独立于全量通过率 |

实际耗时随机器和负载变化。JSON 用例中的 `$spy` 记录调用次数，耗时与计数是不同指标。CI 不设置固定耗时阈值。
