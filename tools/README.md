# 本地工具手册

工具用于开发、源码拆分和 SVG 资源处理，不参与计算器运行时。需要 Node.js 20+，无需安装 npm 依赖。以下命令在项目根目录运行。

```text
tools/
├── cli/       # 命令行工具，可导入其导出函数
├── server/    # 静态服务与受限 Web API
├── shared/    # 共享默认配置、路径校验、暂存发布与回滚
└── web/       # 浏览器工具页面
```

## 本地服务器

```powershell
npm start
npm start -- --port 8080 --open
npm start -- --lan
```

入口为 [run_server.js](./server/run_server.js)，默认仅本机监听、从 8000 查找空闲端口、不自动打开浏览器且不输出 HTTP 访问日志。实际地址以终端输出为准，按 `Ctrl+C` 停止。

| 打开方式 | 可以使用的功能 |
| --- | --- |
| 直接打开仓库根目录的 `index.html` | 可以打开单文件计算器。工作台禁用测试控制台与两个工具入口 |
| `npm start` | 在 `/` 进入工作台，在 `/src/` 预览拆分版本，在 `/test/web/` 运行测试。两个工具页均可调用本机 API |
| `npm start -- --lan` | 可预览计算器并运行浏览器测试。工作台禁用两个写入工具，工具 API 返回 403 |
| `npm start -- --dir src` | `/` 直接打开拆分版计算器。静态目录中没有工作台与测试页 |

只想确认本机工具是否可用时，在同一地址访问 `/api/tools/status` 即可。不要用执行逆向构建来测试连接。

| 参数 | 含义 |
| --- | --- |
| `--dir <PATH>` | 静态服务目录，默认项目根目录 |
| `--port <PORT>` | 十进制整数，默认 `8000`。`0` 由系统分配端口；从 `1–65535` 开始时，端口被占用会继续向上查找，合计最多尝试 1,000 个端口且不超过 `65535` |
| `--local` / `--lan` | 监听 `127.0.0.1`（默认）/ `0.0.0.0` |
| `--open` / `--no-open` | 自动打开 / 不打开浏览器（默认） |
| `--log` / `--no-log` | 输出 / 不输出 HTTP 访问日志（默认） |
| `-h, --help` | 帮助 |

静态服务支持 `GET`、`HEAD` 和 `OPTIONS`。目录 URL 补上尾部斜杠时保留查询参数。没有 `index.html` 的目录返回 403，指向服务目录外的链接返回 404。本机只接受与监听端口匹配的回环主机名或地址，请使用终端显示的地址。本机预览也会屏蔽 `.git`、`.env`、构建备份等私有路径。访问日志只记录时间、方法和路径。

字体允许浏览器私有缓存。再次访问时，服务依据文件句柄的标识、长度与时间生成弱 ETag，匹配 `If-None-Match` 时返回 304。其他响应继续使用 `no-store`。响应限制内容类型嗅探、跨源引用来源和跨源嵌入，SVG 预览另禁用脚本。

从项目根目录提供局域网预览时，静态访问范围限于首页、`dist/Whalgebra.html`、`assets/`、`src/`、`test/web/`、`test/browser/`、`test/cases/` 与 `tools/web/`。即使从本机访问，工具 API 也会返回 403。使用 `--dir` 指定其他目录时，请只放入可信且打算共享的文件。该选项只改变静态目录，本机模式下同源页面仍可调用项目工具。局域网模式还会屏蔽隐藏路径。

### Web 工具 API

工作台提供以下工具页面，对应 API 只在本地 Node 服务中可用，直接打开 HTML 或通过普通静态托管无法执行这些工具。

| 页面 | API |
| --- | --- |
| `tools/web/reverse_build.html` | `POST /api/tools/reverse-build` |
| `tools/web/svg_compressor.html` | `POST /api/tools/svg-compressor` |

两个工具页会在编辑时分别保存路径和构建选项，无需执行工具。使用同一浏览器、同一来源（协议、主机和端口相同）重新打开时，从 `localStorage` 恢复设置。禁用本地存储或清除站点数据后，页面使用默认值。

**逆向构建页面默认勾选「直接覆盖已有目录」**。点击执行前请核对输出目录，构建成功后会整体替换该目录，默认目标为 `src/`。取消勾选后，页面会记住这一选择，遇到已有目录时再询问。单次确认不会重新勾选。CLI 和 API 省略 `force` 时的行为不变。

工具页通过 `GET /api/tools/status` 探测服务，成功响应为 `{"ok":true}`。本机模式下，已知 API 的 `OPTIONS` 请求返回 204，可从 `Allow` 响应头读取支持的方法。

工具 POST 请求使用 `Content-Type: application/json`，正文为 JSON 对象，最多 1 MiB（1,048,576 字节）。携带 `Origin` 时须与服务同源。CLI 请求可以省略 `Origin`。只接受下表列出的字段，未知字段会报错，以免写错参数时覆盖默认目标。省略可选字段时采用工具默认值。路径须为不含控制字符的非空字符串，布尔选项只接受 JSON 的 `true` 和 `false`。正文须为有效 UTF-8。

| 操作 | 请求字段 | 允许的路径 |
| --- | --- | --- |
| 逆向构建 | `inputFile`、`outputDir`、`noDedent`、`force` | 从项目非私有路径读取，输出到 `src/`、其子目录或 `tmp/` 下的专用子目录 |
| SVG 压缩 | `inputDir`、`outputDir`、`tempDir` | 三个目录均在项目 `tmp/` 内，输出不能替换 `tmp/` 本身 |

路径以项目根目录为基准，逻辑路径和解析链接后的实际路径都要通过检查。下面的请求将逆向构建结果写入专用预览目录。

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
| 409 | `OUTPUT_EXISTS` 需确认覆盖，`OUTPUT_BUSY` 表示目录被占用或已变化，先核对目录 |
| 413 / 415 | `BODY_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` |
| 503 | `TOOLS_BUSY`，当前服务已在处理 4 个工具 POST 请求，稍后再试 |

服务接收请求头与整个请求的超时分别设置为 15 和 30 秒。页面探活最多等 5 秒，工具 POST 最多等 120 秒。探活失败可手动重新连接。仅在逆向构建收到 `409 OUTPUT_EXISTS` 且用户确认后，页面才会以 `force: true` 重试一次。断线或超时无法确认发布结果，服务端可能仍在执行，先检查输出再决定是否重试。

## 逆向构建

从 `dist/Whalgebra.html` 提取非空的内联 CSS 和 JavaScript，保留代码注释并改写引用，默认输出到 `src/`。带 `src` 属性的脚本（含 `src=""`）、数据脚本和非 CSS 的 `style` 标签保留原样。工具优先按可用的标签 `id` 命名，否则使用内容摘要，重名时追加序号。

```powershell
# 写入专用预览目录，检查生成的 index.html 及其引用
npm run reverse-build -- --out tmp/reverse-preview
```

CLI 用法：`node tools/cli/reverse_build.js [input_file] [选项]`。

| 参数 | 含义 |
| --- | --- |
| `input_file` | 输入单文件，默认 `dist/Whalgebra.html` |
| `-o, --out <PATH>` | 输出目录，默认 `src` |
| `--no-dedent` | 保留内联代码的缩进及首尾空白，换行符仍按本机格式写出 |
| `-f, --force` | 跳过确认，构建成功后替换已有输出目录 |
| `-h, --help` | 帮助 |

输出包含 `index.html`、`.nojekyll`、`css/`、`js/`。目标目录已存在且未传 `--force` 时，CLI 要求确认。输入 `y` 或 `Y` 才会替换，直接回车取消并正常退出。自动化脚本需要区分成功和取消时，可直接调用下文的 `reverseBuild`。目标须为新路径或已有的普通目录，不能覆盖磁盘根目录、项目根目录、当前工作目录、项目的 `tmp/` 根目录或包含输入文件的目录。

工具先在目标目录旁的临时目录生成完整产物。读取或构建失败时保留旧产物，构建完成后才整体替换目标目录。如果将新产物移入目标目录时失败，工具会尝试恢复旧目录。恢复也失败时，错误消息会给出旧产物的备份路径。

## SVG 压缩

```powershell
npm run compress-svg
# 自定义路径
npm run compress-svg -- --input tmp/input --output tmp/output-css --temp tmp/output-svg
```

工具使用内置 [SVGO 4.1.0](https://github.com/svg/svgo/releases/tag/v4.1.0)，只处理输入目录直属的 `.svg` 普通文件。每个成功文件的 Base64 规则按顺序写入暂存 CSS。仅处理可信素材。压缩不会完整移除 SVG 的主动内容，详见[上游安全说明](https://github.com/svg/svgo/security/advisories/GHSA-w27v-7q3p-w38r)。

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

输入目录不存在时，工具创建该目录，CLI 以状态码 `1` 退出，API 返回 `400 INPUT_CREATED`。放入 SVG 后重新运行。两处输出目录应专供生成文件使用，不能包含输入目录、当前工作目录、项目根目录或项目的 `tmp/` 根目录，也不能彼此嵌套。

| 输入情况 | 结果 |
| --- | --- |
| 没有直属 SVG 文件 | 返回成功数 `0`，保留上次的 CSS 和 SVG |
| 全部 SVG 处理失败 | 报错并保留上次的产物 |
| 至少一个 SVG 成功 | 生成完成后整体替换两处输出，只发布本次成功的文件。总字节数与节省比例仅统计成功项 |

工具在日志中列出处理失败的文件。含 `text`、`tspan`、`textPath` 或 `flowRoot` 的输入会提示先将文字转为轮廓，输出仍需核对字形。

## 在 Node 脚本中调用

在项目根目录启动 `node`，可以直接导入工具。以下示例只优化内存中的 SVG 字符串，不读取或写入素材目录。

```javascript
const { optimizeSvg } = await import("./tools/cli/svg_compressor.js");
const icon = optimizeSvg('<svg width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>');
console.log(icon);
```

| 模块与函数 | 调用约定 |
| --- | --- |
| [reverseBuild](./cli/reverse_build.js) | `await reverseBuild({ inputFile, outputDir, noDedent, force, logger })`。显式指定专用 `outputDir`。默认 `force: false`，已有目录时以 `OUTPUT_EXISTS` 拒绝，不弹出确认 |
| [compressSvg](./cli/svg_compressor.js) | `await compressSvg({ inputDir, outputDir, tempDir, logger })`。发布时会替换两个输出目录。检查 `successCount` 和 `totalFiles` 可以区分空输入、部分成功和全部成功 |
| [createServer](./server/run_server.js) | `await createServer(process.cwd(), 0, false)` 在回环地址使用系统分配的端口，返回 `{ server, host, port }`。测试结束后关闭 `server` |

两个文件工具返回 [Web 工具 API](#web-工具-api) 成功响应中的 `result` 对象。直接调用时通过 `logger` 接收日志，通过异常的 `code` 识别失败。自定义相对路径按进程工作目录解析，默认路径来自 [tool_config.js](./shared/tool_config.js)。HTTP 入口另有项目路径限制，处理外部输入时应保留这层校验。

## 维护工具

工具共用[文件系统辅助函数](./shared/filesystem.js)。服务通过 `resolvePhysicalPath()` 校验实际路径，两种生成工具都通过 `assertSafeOutputPaths()` 检查目录关系，并用 `withStagedDirectories()` 在新产物就绪后替换旧目录。

同一进程拒绝重叠输出和会替换其他活动任务输入的发布。提交前复核实际路径与原目录的设备号、文件编号、修改时间。这些检查不能发现所有文件内容变化，也不提供跨进程锁。请勿同时用 CLI 和 Web 工具写同一目录。发布时若报告恢复失败，保留报错给出的工作区，在确认旧目录 `previous` 和新目录 `output` 内容后再手动恢复。

默认配置见 [tool_config.js](./shared/tool_config.js)。[服务入口](./server/run_server.js) 调用[访问规则](./server/access_policy.js)、[静态服务](./server/static_files.js)和[工具路由](./server/tool_api.js)。工具处理函数按请求加载，CLI 仍可独立使用。浏览器页面复用 `assets/ui/`，修改后运行 `npm test`。计算器同步和部署流程见[开发流程](../docs/toolchain_and_testing.md)，测试维护见[测试手册](../test/README.md)。
