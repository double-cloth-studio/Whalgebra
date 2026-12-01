# 开发、测试与部署

项目使用原生 JavaScript 和 Node.js 20+，`package.json` 未声明 npm 依赖，无需安装依赖即可启动和测试。SVG 工具使用仓库内置的 `assets/lib/svgo.browser.js`。

## 入口与数据流

```text
dist/Whalgebra.html ── reverse-build ──→ src/ ── Pages workflow ──→ 在线计算器
        │
        ├── 浏览器测试控制台：iframe + 真实 Worker
        └── npm test：抽取核心脚本 + Node vm + WorkerTools 同步替身
```

当前没有 `src/` → 单文件的打包脚本。`dist/Whalgebra.html` 是逆向拆分和计算回归测试的输入；计算器代码及注释均以该文件为修改入口。

## 日常开发

```powershell
npm start -- --open
npm test
```

在终端显示的地址打开工作台。工作台的计算器入口和测试控制台均加载 `dist/Whalgebra.html`。要核对部署源码，访问同一服务下的 `/src/`。

修改计算器时：

1. 核对 `dist/Whalgebra.html` 与 `src/` 中对应实现，确认需保留的改动，再直接修改单文件。
2. 将单文件改动先拆到临时目录，检查文件和引用。
3. 确认后同步 `src/`，检查差异并运行测试。
4. 在浏览器验证受影响的页面和真实 Worker 行为。

```powershell
# 首次预览写入新目录，已存在时 CLI 会询问是否替换
npm run reverse-build -- --out tmp/reverse-preview
# 构建成功后会整体替换输出目录，先确认 dist 已包含需保留的 src 改动
npm run reverse-build -- --force
npm test
```

仅修改工具、测试页或文档时，直接验证相应入口。需要核对拆分结果时，将 `--out` 指向专用的临时目录。逆向构建的文件命名、路径限制与覆盖行为见[工具手册](../tools/README.md#逆向构建)。

## 测试覆盖与边界

| 验证入口 | 适用改动 |
| --- | --- |
| `npm test` | 工具链、服务器、测试执行器、表达式编译结构及清单中参与全量运行的 JSON 数值用例 |
| 浏览器测试控制台 | 在真实 Worker 中复查数值用例、调试单个测试集或运行性能基准 |
| 浏览器生命周期回归 | Worker 取消与重启、虚拟列表恢复与定位 |
| 人工浏览器检查 | 模式切换、输入、结果、取消、响应式布局、滚动等受影响流程 |

Node 测试通过 `test/node/helpers/calc_core.js` 抽取发行版的配置与计算脚本，使用 `WorkerTools` 同步替身调用真实数学实现。它复用浏览器 JSON 用例和执行逻辑，但不启动 Web Worker，也不运行计算器完整页面。

数值回归用例保存在 `test/cases/`，浏览器与 Node 共用。日志、编译结构等专项检查位于 `test/node/`。新增用例、运行生命周期回归见[测试手册](../test/README.md)。实时预览、子屏幕提交和键盘操作见[界面检查项](./ui_and_interaction.md#修改后的人工检查)。

## 工具与发布

- `npm run compress-svg` 处理 `tmp/input` 直属的 SVG，将 CSS 和优化后的 SVG 分别写入各自的输出目录。保留旧结果与部分成功的规则见 [SVG 压缩](../tools/README.md#svg-压缩)。
- 本地服务器默认仅本机监听，`--lan` 可开启局域网访问；Web API 的同源、JSON、请求大小和目录限制见[工具手册](../tools/README.md)。
- 推送到 `main` 或提交 PR 时，匹配路径的改动会在 Ubuntu 和 Windows 上分别使用 Node.js 20 运行 `npm test`，也可手动触发。见 [CI 工作流](../.github/workflows/ci.yml)。
- `main` 中的 `src/**` 或部署工作流发生变更时，Pages 上传 `src/`，也支持手动触发。见 [Pages 工作流](../.github/workflows/deploy.yml)。
