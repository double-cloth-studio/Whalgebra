# 本地工具手册

工具用于开发、源码拆分和 SVG 资源处理，不参与计算器运行时。需要 Node.js 20+，无需安装 npm 依赖。以下命令在项目根目录运行。

```text
tools/
├── cli/       # 命令行工具，可导入其导出函数
├── server/    # 静态服务与受限 Web API
├── shared/    # 路径检查和换行处理
└── web/       # 浏览器工具页面
```

## 本地服务器

```powershell
npm start
npm start -- --port 8080 --open
npm start -- --lan
```

入口为 `tools/server/run_server.js`，默认仅本机监听、从 8000 查找空闲端口、不自动打开浏览器且不输出 HTTP 访问日志。实际地址以终端输出为准，按 `Ctrl+C` 停止。

| 参数 | 含义 |
| --- | --- |
| `--dir <PATH>` | 静态服务目录，默认项目根目录 |
| `--port <PORT>` | 十进制整数，默认 `8000`。`0` 由系统分配端口；从 `1–65535` 开始时，端口被占用会继续向上查找，最高到 `65535` |
| `--local` / `--lan` | 监听 `127.0.0.1`（默认）/ `0.0.0.0` |
| `--open` / `--no-open` | 自动打开 / 不打开浏览器（默认） |
| `--log` / `--no-log` | 输出 / 不输出 HTTP 访问日志（默认） |
| `-h, --help` | 帮助 |

静态服务支持 `GET`、`HEAD` 和 `OPTIONS`，禁用缓存，并添加 `nosniff` 和 `Referrer-Policy: same-origin` 响应头。目录 URL 补上尾部斜杠时保留查询参数。缺少 `index.html` 的目录返回 403，指向服务目录外的链接返回 404。`--lan` 仅用于静态预览，工具 API 统一返回 403，即使从本机访问。运行 Web 工具须使用默认的 `--local` 模式。

从项目根目录提供局域网预览时，仅开放工作台、计算器及资源目录。使用 `--dir` 指定其他目录时，请只放入要共享的文件。局域网模式还会屏蔽隐藏路径。

### Web 工具 API

工作台提供以下工具页面，对应 API 只在本地 Node 服务中可用，直接打开 HTML 或通过普通静态托管无法执行这些工具。

| 页面 | API |
| --- | --- |
| `tools/web/reverse_build.html` | `POST /api/tools/reverse-build` |
| `tools/web/svg_compressor.html` | `POST /api/tools/svg-compressor` |

工具页通过 `GET /api/tools/status` 探测服务，成功响应为 `{"ok":true}`。本机模式下，已知 API 的 `OPTIONS` 请求返回 204，可从 `Allow` 响应头读取支持的方法。

工具 POST 请求使用 `Content-Type: application/json`，正文为 JSON 对象，最多 1 MiB（1,048,576 字节）。携带 `Origin` 时须与服务同源。CLI 请求可以省略 `Origin`。省略可选字段时采用工具默认值。传入的路径须为非空字符串，布尔选项只接受 JSON 的 `true` 和 `false`。

| 操作 | 请求字段 | 允许的路径 |
| --- | --- | --- |
| 逆向构建 | `inputFile`、`outputDir`、`noDedent`、`force` | 从项目内读取，输出到 `src/`、`tmp/` 或其子目录 |
| SVG 压缩 | `inputDir`、`outputDir`、`tempDir` | 三个目录均位于项目的 `tmp/` 内 |

路径以项目根目录为基准，服务在解析文件系统链接后检查范围。`--dir` 只选择静态文件的服务目录。下面的请求将逆向构建结果写入专用预览目录。

```json
{ "outputDir": "tmp/reverse-preview", "force": false }
```

成功响应含 `ok: true`、`result` 和 `logs`。错误响应含 `ok: false`、`code` 和 `error`，有运行日志时可查看 `logs`。

| HTTP 状态 | 含义 |
| --- | --- |
| 400 | JSON、字段或路径无效，或工具处理失败 |
| 403 | 来源不允许，或在局域网预览模式下调用工具 API |
| 404 / 405 | 工具 API 路径不存在 / 该路径不支持请求方法 |
| 409 | 逆向构建目标已存在，须确认覆盖 |
| 413 / 415 | 请求体超出上限 / 媒体类型错误 |

浏览器工具页会先检查本地 API 是否可用。逆向构建默认保留已有目录，用户确认覆盖后才以 `force: true` 重试。直接调用 API 的客户端自行决定是否发送覆盖请求。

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

输出包含 `index.html`、`.nojekyll`、`css/`、`js/`。目标目录已存在且未传 `--force` 时，CLI 要求确认。目标须为新路径或已有的普通目录，不能是磁盘根目录、项目根目录或包含输入文件的目录。

工具先在目标目录旁的临时目录生成完整产物。读取或构建失败时保留旧产物，构建完成后才整体替换目标目录。如果将新产物移入目标目录时失败，工具会尝试恢复旧目录。恢复也失败时，错误消息会给出旧产物的备份路径。

## SVG 压缩

```powershell
npm run compress-svg
# 自定义路径
npm run compress-svg -- --input tmp/input --output tmp/output-css --temp tmp/output-svg
```

工具使用内置 SVGO，处理输入目录直属的 `.svg` 文件，不递归遍历子目录。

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

输入目录不存在时，工具创建该目录并退出，放入 SVG 后重新运行。两处输出目录应专供生成文件使用，不能包含输入目录、项目根目录，也不能彼此嵌套。

| 输入情况 | 结果 |
| --- | --- |
| 没有直属 SVG 文件 | 返回成功数 `0`，保留上次的 CSS 和 SVG |
| 全部 SVG 处理失败 | 报错并保留上次的产物 |
| 至少一个 SVG 成功 | 生成完成后整体替换两处输出，只发布本次成功的文件。总字节数与节省比例仅统计成功项 |

工具在日志中列出处理失败的文件。含 `text`、`tspan`、`textPath` 或 `flowRoot` 的输入会提示先将文字转为轮廓，输出仍需核对字形。

## 维护工具

工具共用[文件系统辅助函数](./shared/filesystem.js)。服务通过 `resolvePhysicalPath()` 校验实际路径，两种生成工具都通过 `assertSafeOutputPaths()` 检查目录关系，并用 `withStagedDirectories()` 在新产物就绪后替换旧目录。

命令行入口放在 `cli/`，页面放在 `web/`；页面复用 `assets/ui/` 的样式和脚本。修改后运行 `npm test`。计算器同步和部署流程见[开发流程](../docs/toolchain_and_testing.md)，测试维护见[测试手册](../test/README.md)。
