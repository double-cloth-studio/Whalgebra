# 本地工具手册

本地服务提供[开发与发布主页](../README.md#主页模式)、静态资源、安装包下载和工具 API。命令行工具支持 Pages 站点生成、源码拆分与 SVG 处理。运行环境为 Node.js 20+，工作目录为项目根目录，无需安装 npm 依赖。

```text
tools/
├── cli/       # 命令行工具，可导入其导出函数
├── server/    # 静态服务、发布信息与受限工具 API
├── shared/    # 默认配置、入口标签解析、路径校验、暂存发布与回滚
└── web/       # 浏览器工具页面
```

## 本地服务器

```powershell
npm start
npm start -- --release
npm start -- --release --lan
npm start -- --port 8080 --open
npm start -- --lan
```

[run_server.js](./server/run_server.js) 默认仅监听本机，起始端口为 8000，实际地址见终端输出。`Ctrl+C` 停止服务。

| 运行环境 | 开发模式 `/#development` | 发布模式 `/#release` |
| --- | --- | --- |
| `npm start` | 单文件、测试控制台、逆向构建和 SVG 压缩 | 网页版、本地安装包下载 |
| `npm start -- --release` | 不提供 | 根地址直接显示发布页，右上角为仓库和发行列表 |
| `npm start -- --release --lan` | 不提供 | 所有 IPv4 网络接口上的仅发布服务 |
| `npm start -- --lan` | 单文件和测试控制台。两个工具禁用，工具 API 返回 403 | 网页版、本地安装包下载 |
| 双击根目录 `index.html` | 单文件可用，测试控制台和工具禁用 | 网页版可用，无法读取发布信息，安装包下载禁用 |
| `npm start -- --dir src` | 根地址直接提供计算器，无主页 | 无发布页和安装包服务 |

双模式下，未指定模式或片段无法识别时显示开发模式。顶部链接支持 `Tab` 聚焦、`Enter` 切换和浏览器前进、后退。发布模式独立于工具 API，开发模式首次显示时通过 `GET /api/tools/status` 读取连接状态。连接失败后再次进入开发模式会重新探测，确定为局域网预览后不再探测。

### 启动参数

| 参数 | 含义 |
| --- | --- |
| `--dir <PATH>` | 静态服务目录，默认项目根目录 |
| `--port <PORT>` | 十进制整数，默认 `8000`。`0` 由系统分配端口。从 `1–65535` 开始时，端口被占用会继续向上查找，合计最多尝试 1,000 个端口且不超过 `65535` |
| `--local` / `--lan` | 监听 `127.0.0.1`（默认）/ `0.0.0.0` |
| `--release` | 仅提供发布页、主页资源、网页版、平台下载及只读发布信息。默认关闭，可与 `--lan` 组合 |
| `--open` / `--no-open` | 自动打开 / 不打开浏览器（默认） |
| `--log` / `--no-log` | 输出 / 不输出 HTTP 访问日志（默认） |
| `-h, --help` | 帮助 |

静态服务支持 `GET`、`HEAD` 和 `OPTIONS`。目录 URL 补上尾部斜杠时保留查询参数。没有 `index.html` 的目录返回 403，指向服务目录外的链接返回 404。本机只接受与监听端口匹配的回环主机名或地址。本机预览也会屏蔽 `.git`、`.env`、构建备份等私有路径。访问日志只记录时间、方法和路径。

字体允许浏览器私有缓存。再次访问时，服务依据文件句柄的标识、长度与时间生成弱 ETag，匹配 `If-None-Match` 时返回 304。其他响应使用 `no-store`。响应限制内容类型嗅探、跨源引用来源和跨源嵌入，SVG 预览另禁用脚本。

`--release` 下的首页忽略模式片段，`/test/`、`/tools/`、`/api/tools/` 和 `/dist/Whalgebra.html` 均不可用。对工具 API 的请求返回 404。页面与资源的请求路径及实际目标都须符合[访问规则](./server/access_policy.js)。

项目根目录的双模式局域网预览开放首页、`dist/Whalgebra.html`、符合下表命名规则的安装包、`assets/`、`src/`、`test/web/`、`test/browser/`、`test/cases/`、`tools/web/` 与只读发布信息。隐藏路径不可见。此时来自本机的工具 API 请求也返回 403。

`--dir` 控制静态目录。双模式服务中，自定义目录的文件对访问者可见。本机的同源页面仍可调用项目工具，目录内容须可信且允许共享。

### 版本与下载

项目根目录服务提供只读 `GET /api/releases`，支持 `HEAD` 和 `OPTIONS`，其他方法返回 405。JSON 响应包含 `ok: true` 和以下字段。版本号按平台独立读取，未知时为 `null`，主页省略版本及其分隔符。

| 字段 | 数据来源 | 主页用途 |
| --- | --- | --- |
| `development` | 双模式为 `true`，`--release` 为 `false` | 控制模式切换器和开发入口是否可见 |
| `standalone` | `dist/Whalgebra.html` 文件头的 `Whalgebra Version` 标记，`--release` 下为 `null` | 开发模式的工作区版本 |
| `web` | `src/index.html` 文件头的同名标记 | 网页版链接 |
| `installers.windows` | `dist/whalgebra-vX.Y.Z-win-x64.exe` 或 `dist/whalgebra-win-x64.exe` | Windows x64 下载 |
| `installers.android` | `dist/whalgebra-vX.Y.Z.apk` 或 `dist/whalgebra.apk` | Android 下载 |

[发布信息模块](./server/releases.js)只读取文件开头的 4 KiB。`X.Y.Z` 为三段十进制数字。每次查询按平台并行检查，优先读取最高版本的文件头，不可用时依次回退，最后检查无版本文件。安装包对象含 `name` 和 `version`，下载地址为 `/dist/<name>`。无版本文件可下载，页面只显示平台和格式。

缺失、空文件、Git LFS 指针和符号链接均不作为可用安装包。对应平台缺少文件时，`installers` 省略该项。浏览器无法获取发布信息或某平台没有本地安装包时，对应的下载按钮禁用并显示 `Unavailable`。HTTP 页面缺少有效的开发模式标志时仅显示发布页。

### Web 工具 API

开发模式提供两个工具页面。写入操作仅适用于本机 Node 服务。

| 页面 | API |
| --- | --- |
| `tools/web/reverse_build.html` | `POST /api/tools/reverse-build` |
| `tools/web/svg_compressor.html` | `POST /api/tools/svg-compressor` |

两个工具页分别在同源 `localStorage` 中保存路径和构建选项。保存与执行相互独立。浏览器禁用存储、数据损坏或站点数据为空时使用默认值。

**逆向构建页面默认勾选 `Overwrite without asking`**，默认输出目标为 `src/`。构建成功时整体替换目标目录。关闭该选项后，已有目录需要单次覆盖确认，选择会保留。CLI 和 API 的 `force` 默认值为 `false`。

工具页通过 `GET /api/tools/status` 探测服务，成功响应为 `{"ok":true}`。双模式本机服务中，已知工具 API 的 `OPTIONS` 请求返回 204，可从 `Allow` 响应头读取支持的方法。

工具 POST 请求使用 `Content-Type: application/json`，正文为 JSON 对象，最多 1 MiB（1,048,576 字节）。携带 `Origin` 时须与服务同源。CLI 请求可以省略 `Origin`。只接受下表列出的字段，未知字段会报错，请求不会执行。省略可选字段时采用工具默认值。路径须为不含控制字符的非空字符串，布尔选项只接受 JSON 的 `true` 和 `false`。正文须为有效 UTF-8。声明长度超限时直接返回 413，分块上传也按实际字节数执行相同上限。

| 操作 | 请求字段 | 允许的路径 |
| --- | --- | --- |
| 逆向构建 | `inputFile`、`outputDir`、`noDedent`、`force` | 从项目非私有路径读取，输出到 `src/`、其子目录或 `tmp/` 下的专用子目录 |
| SVG 压缩 | `inputDir`、`outputDir`、`tempDir` | 三个目录均在项目 `tmp/` 内，输出不能替换 `tmp/` 本身 |

路径以项目根目录为基准，逻辑路径和解析链接后的实际路径都要通过检查。下例的输出目标为专用预览目录，禁止直接覆盖。

```json
{ "outputDir": "tmp/reverse-preview", "force": false }
```

POST 成功响应包含 `ok: true`、`result` 和字符串数组 `logs`。逆向构建返回 `inputPath`、`outputPath`、`outputHtmlPath`、`cssCount`、`jsCount`。SVG 返回目录路径 `inputPath`、`outputPath`、`tempPath` 及 `totalFiles`、`successCount`，有产物时还返回 `outputFile`、`totalOriginalSize` 与 `totalOptimizedSize`。结果和日志可含本机路径，分享前请脱敏。

错误响应含 `ok: false`、`code` 和 `error`，有运行日志时可查看 `logs`。

| HTTP 状态 | 含义 |
| --- | --- |
| 400 | `INVALID_JSON`、`INVALID_ARGUMENT`、`PATH_OUTSIDE_PROJECT`、`PATH_NOT_ALLOWED` 等参数或路径错误，也包括 `INPUT_CREATED`、`NO_VALID_SVG` 等工具错误 |
| 403 | `FORBIDDEN_HOST`、`FORBIDDEN_ORIGIN`、`TOOLS_DISABLED_IN_LAN` |
| 404 / 405 | `NOT_FOUND` / `METHOD_NOT_ALLOWED` |
| 409 | `OUTPUT_EXISTS` 需确认覆盖，`OUTPUT_BUSY` 表示目录被占用或已变化，请求未发布 |
| 413 / 415 | `BODY_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` |
| 503 | `TOOLS_BUSY`，当前服务已在处理 4 个工具 POST 请求，稍后再试 |

服务接收请求头与整个请求的超时分别设置为 15 和 30 秒。页面探活最多等 5 秒，工具 POST 最多等 120 秒。探活失败可手动重新连接。仅在逆向构建收到 `409 OUTPUT_EXISTS` 且用户确认后，页面才会以 `force: true` 重试一次。断线、超时、缺少有效计数或日志格式错误时不会自动重试，服务端任务可能仍在执行，实际结果以输出目录为准。

## 生成 Pages 站点

在项目根目录运行以下命令，打开终端显示的地址即可预览仅发布主页。

```sh
npm run build:pages
npm start -- --release --dir tmp/pages
```

[生成脚本](./cli/build_pages.js)在专用暂存目录组装静态主页、样式、图标、字体和网页版。网页版只复制 `src/index.html`、`src/.nojekyll` 和入口引用的 `js/*.js`、`css/*.css`。构建拒绝重定向的资源和越界引用（`INVALID_PAGE_RESOURCE`）。输出目录不得与 `src/`、`assets/`、`dist/` 或它们的实际路径重叠（`UNSAFE_OUTPUT`）。

构建器和逆向构建共用[标签与属性解析](./shared/html.js)。入口的 `script src` 和 `link href` 支持不同引号、属性顺序和等号两侧的空白。注释、`data-src` 和内嵌的 `data:` 地址不参与文件复制。

每个平台按[版本与下载](#版本与下载)选取一个安装包，保留原文件名并将版本和相对下载地址写入主页。只检出 Git LFS 指针时，可先运行 `git lfs pull --include="dist/*.exe,dist/*.apk"` 获取实体文件。

生成完成后发布到 `tmp/pages/`，安装包位于 `tmp/pages/dist/`。已有目录默认保留并返回 `OUTPUT_EXISTS`。确认目录仅含旧产物后，可用 `npm run build:pages -- --force` 整体替换。本地构建允许缺少平台文件，[Pages 工作流](../docs/toolchain_and_testing.md#部署范围)要求两个平台的安装包都可用才会上传。

## 逆向构建

输入须为非空的 UTF-8 文本。空白文件、Git LFS 指针和损坏的 UTF-8 会触发 `INVALID_INPUT_FILE`，不会替换已有目录。

从 `dist/Whalgebra.html` 提取非空的内联 CSS 和 JavaScript，保留代码注释并改写引用，默认输出到 `src/`。带 `src` 属性的脚本（含 `src=""`）、数据脚本和非 CSS 的 `style` 标签保留原样。工具优先按可用的标签 `id` 命名，否则使用内容摘要，重名时追加序号。

```powershell
npm run reverse-build -- --out tmp/reverse-preview
```

命令格式为 `node tools/cli/reverse_build.js [input_file] [options]`。

| 参数 | 含义 |
| --- | --- |
| `input_file` | 输入单文件，默认 `dist/Whalgebra.html` |
| `-o, --out <PATH>` | 输出目录，默认 `src` |
| `--no-dedent` | 保留内联代码的缩进及首尾空白，换行符仍按本机格式写出 |
| `-f, --force` | 跳过确认，构建成功后替换已有输出目录 |
| `-h, --help` | 帮助 |

输出包含 `index.html`、`.nojekyll`、`css/`、`js/`。目标目录已存在且未传 `--force` 时，CLI 要求确认。输入 `y` 或 `Y` 才会替换，直接回车取消并正常退出。自动化脚本需要区分成功和取消时，可直接调用下文的 `reverseBuild`。目标须为新路径或已有的普通目录，不能覆盖磁盘根目录、项目根目录、当前工作目录、项目的 `tmp/` 根目录或包含输入文件的目录。

完整产物位于目标目录旁的专用暂存目录。读取或构建失败时原目录保持不变。发布失败时工具自动尝试恢复原目录，恢复失败的错误消息包含备份路径。

## SVG 压缩

```powershell
npm run compress-svg
# 自定义路径
npm run compress-svg -- --input tmp/input --output tmp/output-css --temp tmp/output-svg
```

工具使用内置 [SVGO 4.1.0](https://github.com/svg/svgo/releases/tag/v4.1.0)，只处理输入目录直属的 `.svg` 普通文件。损坏的 UTF-8 计为单个文件失败。成功文件的 Base64 规则按顺序分批写入暂存 CSS。仅处理可信素材。压缩不会完整移除 SVG 的主动内容，详见[上游安全说明](https://github.com/svg/svgo/security/advisories/GHSA-w27v-7q3p-w38r)。

| 参数 | 默认值 | 用途 |
| --- | --- | --- |
| `-i, --input <PATH>` | `tmp/input` | SVG 输入 |
| `--output <PATH>` | `tmp/output-css` | CSS 输出 |
| `--temp <PATH>` | `tmp/output-svg` | 优化后的 SVG 输出，供检查 |
| `-h, --help` | — | 帮助 |

默认按文件名顺序生成 `icons.css`，图标高度为 `5dvmin`。转换为 CSS 类名后遇到重名时，后续项依次追加 `_2`、`_3` 等后缀。例如 `sin.svg` 的规则为

```css
._sin_ {
    height: 5dvmin;
    content: url(data:image/svg+xml;base64,...);
}
```

输入目录不存在时，工具创建该目录，CLI 以状态码 `1` 退出，API 返回 `400 INPUT_CREATED`。两处输出目录应专供生成文件使用，不能包含输入目录、当前工作目录、项目根目录或项目的 `tmp/` 根目录，也不能彼此嵌套。

| 输入情况 | 结果 |
| --- | --- |
| 没有直属 SVG 文件 | 返回成功数 `0`，保留现有 CSS 和 SVG |
| 全部 SVG 处理失败 | 报错并保留现有产物 |
| 至少一个 SVG 成功 | 两处输出整体替换，仅包含成功项。总字节数与节省比例仅统计成功项 |

日志包含失败文件和文字元素提示。`text`、`tspan`、`textPath` 或 `flowRoot` 的显示依赖可用字体，轮廓路径可保留固定字形。

## 在 Node 脚本中调用

以下示例适用于项目根目录的 Node.js 控制台，输入和输出均为内存中的 SVG 字符串。

```javascript
const { optimizeSvg } = await import("./tools/cli/svg_compressor.js");
const icon = optimizeSvg('<svg width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>');
console.log(icon);
```

| 模块与函数 | 调用约定 |
| --- | --- |
| [buildPages](./cli/build_pages.js) | `await buildPages({outputDir, force})` 返回站点目录，默认值为 `tmp/pages` 和 `false` |
| [reverseBuild](./cli/reverse_build.js) | `await reverseBuild({ inputFile, outputDir, noDedent, force, logger })`。显式指定专用 `outputDir`。默认 `force: false`，已有目录时以 `OUTPUT_EXISTS` 拒绝，不弹出确认 |
| [compressSvg](./cli/svg_compressor.js) | `await compressSvg({ inputDir, outputDir, tempDir, logger })`。发布时会替换两个输出目录。检查 `successCount` 和 `totalFiles` 可以区分空输入、部分成功和全部成功 |
| [createServer](./server/run_server.js) | `await createServer(process.cwd(), 0, false)` 在回环地址使用系统分配的端口。第四个参数是日志函数，第五个参数可传 `{releaseOnly: true}`。返回 `{server, host, port}`，调用方负责关闭 `server` |

`reverseBuild` 和 `compressSvg` 返回 [Web 工具 API](#web-工具-api) 成功响应中的 `result` 对象。直接调用时通过 `logger` 接收日志，通过异常的 `code` 识别失败。自定义相对路径按进程工作目录解析，默认路径来自 [tool_config.js](./shared/tool_config.js)。HTTP 入口另有项目路径限制，处理外部输入时应保留这层校验。

## 目录发布与并发

[服务入口](./server/run_server.js)使用[访问规则](./server/access_policy.js)、[静态服务](./server/static_files.js)和[工具路由](./server/tool_api.js)。工具处理函数按请求加载。命令行工具与浏览器表单共用[默认配置](./shared/tool_config.js)和[文件系统辅助函数](./shared/filesystem.js)。

| 约束 | 行为 |
| --- | --- |
| 实际路径 | `resolvePhysicalPath()` 解析现有目录和链接，`assertSafeOutputPaths()` 限制输入与输出的包含关系 |
| 发布 | `withStagedDirectories()` 仅发布完整的暂存产物，发布时复核实际路径、设备号、文件编号和修改时间 |
| 并发 | 同一进程拒绝重叠输出和会替换活动输入的任务。目录元数据无法覆盖所有内容变化，也没有跨进程锁 |
| 恢复 | 发布和恢复均失败时，错误消息指明保留的工作区。`previous` 为原目录，`output` 为暂存产物 |

相关文档包括[开发、测试与部署](../docs/toolchain_and_testing.md)和[测试手册](../test/README.md)。
