> **已停更（2026-12-28）**：本插件的能力已合并进 [余额聚合监控（gateway-wallet）](https://github.com/ai-sherry-dev/guada-plugin-gateway-wallet)，
> 余额与 CPA 额度共用一套悬浮窗（每个实例一个小球）。仓库保留供参考，不再更新。

# CPA 额度监控（cpa-quota）

GuaDa 的 [CliProxyAPI](https://github.com/router-for-me/CLIProxyAPI)（CPA）额度悬浮窗：
页面右下角常驻一个圆环小球，显示全部账号里最紧迫窗口的**保守剩余额度**；点击展开面板，
按「实例 → 账号 → 额度窗口」查看 Codex、Claude、Antigravity、Gemini CLI、Kimi、xAI/Grok
等厂商的额度、套餐与近期用量。

移植自 [dsh-client-ui-cpa-quota](https://github.com/wkscc310/dsh-client-ui-cpa-quota)（DSH 插件，MIT），
额度解析与聚合逻辑 1:1 保留；架构按 GuaDa 插件模型重做为**后端取数 + 前端展示**。

## 功能

- **悬浮球**：圆环按"还能用多少"画弧，中心是百分比——已耗尽的账号（某个额度窗口打 0%）不计入，只要还有账号能用就按它们的保守最小值显示；耗尽账号数用红色提示（头部徽章、小球右上角红点）。绿 ≥ 阈值（默认 60%），黄 < 阈值，红 全部耗尽 / 出错，灰 加载中 / 未配置密钥。可拖拽，位置记忆。
- **面板**：每个实例列出全部账号——名称、厂商、使用中 / 可用 / 已禁用、套餐（Pro / Max / Plus…），按额度组归类的窗口行（5 小时 / 每周 / 每月）带进度条与「N 小时 N 分钟后刷新」，以及近 24h 请求 / token 统计。
- **账号按紧迫度排序**：耗尽 → 低额度 → 使用中 → 正常闲置 → 禁用；耗尽 / 低额度 / 使用中的默认展开，正常闲置的折叠成一行（名称 + 最紧迫窗口百分比 + 细条），点头部切换。实例标题吸顶，账号多时也不会迷失在长滚动里。
- **键盘与窄屏**：小球可聚焦，Enter / 空格 开合，Esc 收起；窄屏下面板自动放到小球上方，宽度不超过视口。
- **自动发现**：读取宿主「模型供应商」里启用的条目，对每个 `baseURL` 探测管理 API 指纹；只有真正的 CPA 才会被加入，普通 OpenAI 兼容地址不会出现空圆环。也可手动添加。
- **使用中识别**：CPA 的逐请求用量队列喂给本地 7 天账本，带「使用中」徽章；悬浮球在有活跃账号时只反映这些账号的额度。
- **一键开启用量统计**：CPA 未开启 `usage-statistics-enabled` 时面板会提示，点一下即可开启。
- **定时刷新**：默认 10 分钟一次（可调 1–1440），刷新失败保留上次成功数据并标红。标题栏图标可开关面板（宿主 v6+）。
- **设置在宿主设置页**：注册 `settings` slot，入口在「设置 → 插件 → CPA 额度监控」；悬浮窗只负责监控，齿轮 / 「去配置」经 `host.openSettings(pluginId)` 一键跳过去。

## 界面

悬浮窗为玻璃风格：面板与悬浮球都是半透明毛玻璃（`backdrop-filter`），进度条为发光渐变，套餐用渐变字，百分比是视觉焦点。
亮/暗两套配色按宿主 `--gd-color-*` token 的计算亮度自动切换（皮肤包改了主题名也能判对），
判定失败时退回 `data-theme` 名称与系统偏好。设置页是全宽卡片式，跟随宿主 token。

## 与参考实现的差异

| | dsh-client-ui-cpa-quota（DSH） | 本插件（GuaDa） |
|---|---|---|
| 取数位置 | 浏览器直连 CPA 管理 API（依赖 CORS 开放） | 后端 Node `fetch`，无 CORS 顾虑 |
| management key 存储 | 浏览器 `localStorage` | 后端 `dataDir/config.json`（0600），RPC 永不回传 |
| 实例发现来源 | DSH 的 `llm.providers` | 宿主 `GET /api/v1/providers`，前端取列表交后端探测 |
| 模型过滤 | 跟随当前选中模型 | 面板展示全部账号；聚合逻辑（`accountsForModel` 等）已移植，悬浮球按「使用中」账号聚合 |
| 账本存储 | `localStorage` | `dataDir/ledger/<base>.json` |
| 文案 | 解析时写死中英 | 后端产出语言无关结构（`windowType` / `resetAt` / 原始 label），前端按宿主 `runtime.locale` 本地化 |

## 安装

客户端「插件 → 安装插件」，填仓库地址或本地目录：

```text
github:ai-sherry-dev/guada-plugin-cpa-quota
local:<本插件目录>
```

启用后右下角出现小球。

## 使用

1. 在宿主「模型供应商」里已有指向 CPA 的条目（`apiUrl` 形如 `http://127.0.0.1:8317/v1`）并处于启用状态——插件会自动识别，面板里显示为「待配置密钥」。
2. 点悬浮窗的齿轮（或「去配置」）跳到「设置 → 插件 → CPA 额度监控」，在该实例下填入 CPA 的 **management key** → 「保存密钥」。
3. 没有 supplier 条目也可以在设置页「手动添加实例」。
4. **移除实例**：每个实例旁有红色的「移除实例」（点两次确认）。手动添加的实例直接删除；自动发现的实例会删除密钥并隐藏——它仍会被探测到，可在「自动发现 → 已隐藏的实例」里恢复显示。

## 数据与存储

全部落在 `api.getDataDir()`（`$USERDATA/plugins-data/cpa-quota/`），不写安装目录：

```text
config.json         设置 + 实例（含 management key，0600）+ 已隐藏的自动发现实例
probe-cache.json    baseURL → CPA 指纹结论（命中/非 CPA 缓存 1 小时，不可达 2 分钟重试）
snapshot.json       每个实例最后一次成功的额度快照（重启后先显示旧数据并标 stale）
ledger/<base>.json  用量账本（7 天 / 4000 条）
```

## 开发

零运行时依赖。前端有两个入口（悬浮窗 `QuotaOverlay`、设置页 `QuotaSettings`），`frontend/build.mjs`
用 vite 的 JS API 逐个打成单文件 IIFE 注册到 `__GuaDaModuleLoader__`（宿主按 `<component>.js/.css` 取产物），
`vue` 走宿主共享实例。

```bash
npm run check     # node --check 全部后端文件
npm test          # node:test，49 个用例，内置进程内 mock CPA，不访问外网
npm run build     # 前端构建 → frontend/dist/{QuotaOverlay,QuotaSettings}.{js,css}（产物需提交）
```

后端模块：

| 文件 | 职责 |
|---|---|
| `lib/util.js` | 类型容忍读取、窗口类型、套餐解析、JWT 声明、baseURL 归一化 |
| `lib/cpa-client.js` | CPA 管理 API 客户端：指纹探测、`api-call` 转发、auth-files、用量队列 |
| `lib/parsers.js` | 各厂商额度响应 → 语言无关的 `windowRow` |
| `lib/accounts.js` | `queryAccount` / `refreshInstance`：按厂商走上游额度接口 |
| `lib/ledger.js` | 用量账本 |
| `lib/aggregate.js` | 级别 / 账号 ↔ 模型匹配 / 窗口分组 |
| `lib/store.js` | dataDir 持久化与配置归一化 |
| `lib/service.js` | 实例合并、定时刷新、RPC 快照 |

RPC：`get_state` / `discover` / `save_instance`（`remove` 移除、`unignore` 恢复显示）/ `update_settings` / `refresh` / `enable_usage_stats`。
槽位：`overlay`（`loadMode: immediate`）+ `shell.titlebar` + `settings`（设置页入口）。
跳转依赖宿主桥 `host.openSettings(pluginId)`；旧宿主没有该方法时回退到组件实例上的 `$router`。

## 已知限制

- 后端与 CPA 之间需要网络可达：宿主跑在远端、CPA 在本机时探测不到，这种情况请手动添加实例并确保后端能访问。
- 用量队列是「读取即消费」：若另有消费者同时读取 CPA 的 `usage-queue`，记录会被分走。
- 上游额度接口（ChatGPT `wham/usage`、Anthropic OAuth、Cloud Code 等）均为逆向观察所得，上游变更后需要跟进解析器。

## 许可证

[MIT](./LICENSE)
