# 上下文生命体征 · Context Vitals

DeepSeek Harness（DSH）本地插件：带左侧栏入口的对话状态仪表盘、百分制风险评分、风险预警、一键无损交接、导入/导出，以及对话内快捷指令「状态检测」「测一下」「你降智了吗」。

完整功能、评分机制、隐私说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 安装

从 GitHub 安装（`dsh` 0.3.0-rc.4 及以上）：

```sh
dsh plugin add github:lzu123/dsh-context-vitals
```

也可以在 DSH 的插件管理器中安装一个本地目录（需要先取得本仓库源码）。安装并启用后，左侧栏会出现「上下文生命体征 / Context Vitals」入口。

## 目录

| 路径 | 作用 |
| --- | --- |
| `index.js` | 宿主端（ESM）：注册 `context_vitals` 工具与快捷指令系统提示词；读取当前会话本地观测并生成报告 |
| `src/engine.cjs` | 纯函数评分引擎：评分、预警、建议、置信度、交接备忘录、导入/导出解析、剪贴板写入（宿主端与界面端共用同一份源码） |
| `src/i18n.cjs` | 中英文扁平词典（宿主与界面共用） |
| `src/client.js` | 界面端源码：侧栏图标入口、主面板仪表盘、进度条、数据录入、交接卡片、导入/导出 |
| `scripts/build-client.cjs` | 把 `src/engine.cjs`、`src/i18n.cjs`、`src/client.js` 打包成单个 `client.js`；支持 `--check` 仅校验不写入 |
| `client.js` | 生成的浏览器端产物（请勿手改，改 `src/` 后重建） |
| `cordis.patch.yml` | DSH bundle 补丁：插入 `id: dsh-context-vitals` 的插件条目 |
| `locale/zh.json`, `locale/en.json` | 插件管理器的标题、描述与详情文档路径 |
| `icon.svg` | 插件管理器的展示图标（36×36 源文件）；侧栏入口使用随主题着色的内联线性图标 |
| `tests/` | 引擎、打包与注册、宿主、五场景测试 |

## 使用

1. 点击左侧栏「上下文生命体征 / Context Vitals」打开仪表盘；它为当前对话自动读取本机可读的上下文占用与轮数。
2. 在顶部切换「宽松 / 普通 / 严格」评分模式。
3. 话题数、异常表现、覆盖值在「数据与手动补充」里填写，或让助手在快捷指令时基于对话证据估计。
4. 填写交接内容（可留空，占位会明确标注待补充）后一键复制 Markdown 交接备忘录；也可以复制检测 JSON、导入到侧栏。

面板只读取选中对话在本机的投影数据；对话内快捷指令由助手调用 `context_vitals` 工具后给出可导入的 JSON。把 JSON 粘贴到「导入 / 导出检测结果」即可同步到面板。

所有输入只存在于当前页面内存，不持久化、不出网。

## 主题标签

`dsh-plugin` · `deepseek-harness` · `dsh-plugin-ui`

## 开发

```bash
node scripts/build-client.cjs            # 重建 client.js
node scripts/build-client.cjs --check    # 校验产物是否与源码同步
node --test --test-isolation=none tests/engine.test.cjs tests/bundle.test.cjs tests/host.test.cjs tests/scenarios.test.cjs
```

修改 `src/client.js`、`src/engine.cjs` 或 `src/i18n.cjs` 后必须重建 `client.js`；安装后重新加载/重新启用插件使宿主端与界面端生效。
