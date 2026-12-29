# 鲸时 · dsh-whaletime

在 DSH 宿主中给指定的原会话安排自然醒和自主计划。沿用会话里已有的人设、记忆和工具，醒来后可以做事、分享，也可以直接休息。

支持 DSH `0.4.0-rc.1` 和 `0.3.0-rc.4`。满足折叠条件并成功调用 `whaletime_rest` 的静默回合会折叠为一行时间和活动名头，减少后续模型请求重复携带的上下文；DSH 原始会话事件仍可追溯。真人插话、已生成正文或工具失败时保留现场。

## 安装

在已安装 DSH 的环境中，从 GitHub 安装到要使用的 profile（以下以 `web` 为例）：

```bash
dsh plugin --profile web add github:xingchen-c/dsh-whaletime
```

重新启动该 profile，在 Web「设置 → 鲸时」里选择会话或工作区并保存。默认未选择任何目标，不会自动唤醒。源码直接使用 JavaScript，无需构建。

也可以从本地源码安装：

```bash
git clone https://github.com/xingchen-c/dsh-whaletime.git
cd dsh-whaletime
dsh plugin --profile web add .
```

## 配置与工具

入口 `src/host.mjs`，由 `cordis.patch.yml` 注册。默认 `scopeMode: sessions`、`sessionIds: []`、`workspacePaths: []`，未绑定时不启动调度或写状态。配置可以在设置界面编辑；以下是配置示例：

```yaml
scopeMode: sessions # sessions 按会话；workspaces 按工作区
sessionIds: [your-session-id]
workspacePaths: []
timezone: Asia/Shanghai
active: '08:00-23:00'
minMinutes: 60
maxMinutes: 180
rollEnabled: false # 仅自然醒前掷骰，默认关闭
wakeChance: 50 # 基础命中率，1–100%
missBonus: 10 # 每次未中增加的百分点，0–100
idleMinutes: 10
mergeMinutes: 5
quiet: '22:00-08:00'
cooldownMinutes: 120
dailyLimit: 2
nearThresholdMinutes: 20 # 距用户上次说话不足这么多分钟 → 刚聊过
nearFactor: 0.15 # 刚聊过，更难开口
farThresholdMinutes: 360 # 超过这么多分钟 → 冷久了
farFactor: 1.5 # 冷久了，更想找用户
```

时段左闭右开，支持跨午夜，起止相同表示全天。自然醒间隔按整数分钟随机抽取；非全天时最短间隔须小于窗口，最长间隔按窗口可容纳的范围截断。`active` 不限制计划；`quiet`、冷却和每日上限作为搭话限制状态写入唤醒提示，由小鲸鱼按提示遵守，不阻止静默活动。`dailyLimit: 0` 提示当前禁止主动搭话。合并只等到窗口内最后一个已知到期点，不提前执行。交谈结束重新计算空闲时间，宿主任务和未完成的活动优先。

时机因子按距上次交谈的时间决定：少于 `nearThresholdMinutes` 时取 `nearFactor`，多于 `farThresholdMinutes` 时取 `farFactor`，其余为 `1`。因子和对应建议写进唤醒提示，历史记录在 `timing` 里。是否搭话由模型决定。

开启「自然醒前掷骰」后，到点先在本地掷一次，命中率为 `min(100, wakeChance × 时机因子 + 连续未中次数 × missBonus)`。默认参数下，第一次刚聊过为 7.5%，平常为 50%，冷久了为 75%。未中只记日志并安排下次，不调用模型；命中清零加成。到期计划（包括与自然醒合并的计划）跳过掷骰，不改变连失次数。

### 生效范围

- `scopeMode: sessions`（默认）：只对 `sessionIds` 中的会话生效。
- `scopeMode: workspaces`：按 `cwd` 精确匹配所选目录，排除子目录、子代理、side 和归档会话。**每个工作区共享一次自然醒、搭话冷却和每日额度**。自然醒只进最近有真人发言的会话；没有发言记录时等待交谈。换会话不重抽时间。各会话的计划仍回到各自的原会话，按工作区串行处理。

## 设置界面

DSH Web 的「设置 → 鲸时」由 `src/client/index.js` 提供，可以编辑上面的全部配置，保存后立即生效，不需要重启 DSH。顶部用单选切换「按工作区 / 按会话」，搜索并勾选目标；不选任何目标时保持休眠，取消目标的会话停止调度并保留原有状态文件。表单会校验时区、自然醒间隔与活跃时段的约束。设置通过 DSH 设置服务写回 profile 的 `cordis.patch.yml`，重启后保留。

「生效范围」展示可使用计划工具的会话。另一种模式的名单保留，当前不参与匹配。「唤醒与计划」显示实际自然醒目标和原定时间；开启掷骰后显示下次掷骰时间。计划按到期时间排序，支持确认取消。已开始执行的计划无法在页面撤回。

「最近触发」可按会话、日期和活动筛选，显示最近 20 条匹配记录。时间按已保存的时区显示。可查看原定与实际时间、活动结果、时机因子、掷骰结果、搭话限制、折叠状态和名头或原因。刷新计划或日志都会保留设置草稿。

## 会话工具

- `whaletime_set`：`intent` 加一个时间规则。`at` 指定含偏移的 ISO 时间，例如 `2030-01-01T21:00:00+08:00`；`afterMinutes: 30` 为相对延时；`everyMinutes: 30` 为固定间隔，首次在一个间隔后。时间规则三选一。
- `whaletime_list`：查看当前计划、自然醒和预计检查时间。
- `whaletime_update`：按 `id` 更新意图或替换时间规则。要把本次到期的事改期，需要提交新时间。`whaletime_cancel` 按 `id` 取消。
- `whaletime_history`：只查本会话，默认按时间倒序返回最近 5 条，`limit` 可取 1–20。摘要包含触发方式、活动、搭话限制、正文生成状态和静默原因。
- `whaletime_rest`：仅自主回合可用。直接休息不填标题；做事后静默可传 `title` 和简短 `reason`。成功收尾后，下一轮只看到如 `[鲸时 2030-01-01 12:30:00] 写完月亮日记` 的一行，或「安静休息」。真人插话、已发言、工具失败、回合异常、无法确认消息边界时保留现场。不会追溯改写升级前的会话。

折叠时保留工作区指令、运行时快照、技能目录、时间提示和宿主工具变更。本轮工具调用产生的重复提醒随调用一起折叠。若遇到未知消息、工具记录不完整，或无法在保留工具变更的同时折叠活动，整轮保留并记录 `folded: false`。设置页可直接查看「已折叠 / 未折叠」。

## 状态与排查

每个会话一份 `$DSH_HOME/whaletime/<URL 编码的会话 ID>.json`，未设置 `DSH_HOME` 时为 `~/.dsh/whaletime/`。通过临时文件替换保存；按单宿主单实例使用。**不要把状态文件提交到仓库**，其中包含计划意图、错误和可选静默原因。时间为 Unix 毫秒，日界线和提示按配置时区。

- 按工作区时，`workspaces/` 目录下每个工作区一份共享状态，保存自然醒时间、未中次数和搭话用量。首次升级合计当前范围当天已用次数，忽略旧会话的独立自然醒时间。
- `plans[].nextDueAt`、`naturalAt` 为原定时间；`retryAt` 为顺延检查时间。重启跳过错过的自然醒和积压周期，保留过期单次计划。恢复失败保留计划并稍后重试，不另开会话。
- `running` 是当前检查点。活动另存同名 `.jsonl`，包含起止时间、计划、时机因子、工具名及成败、活动和结束原因。只有 `silent-work` 留名头：依次取 `rest.title`、`rest.reason` 或工具名，压为单行、最多 80 个字符。重启时已进入模型的中断活动保留现场，不自动重放；未接纳的计划继续等候。
- `generatedText` 只代表本轮生成过可见正文；`sentAt` 是首次生成可见正文的时间，不是通道送达确认（插件不拦截出站）。第一次可见正文时把 `day`、`count` 加一，同一回合后续分片不重复计；`lastSentAt` 用于冷却。实现是协作式的：模型若违背提示在受限回合输出正文，消息仍会发出并如实计数。

首次加载时自动把旧 `history[]` 迁移到 `.jsonl`。历史只追加，查询从文件末尾读取，不自动清理。连续恢复失败只记录首次，重试间隔从 1 分钟逐步翻倍，上限 60 分钟。避免在同一会话重复启用其他自动唤醒插件。

## 离线复验

验证环境为 Node.js 26.15.1。安装开发依赖后运行测试：

```bash
npm install
npm test
```

测试使用真实 Cordis、AgentLoop、工具注册和 JSONL 存储；时钟、模型响应、日记工具及通道是本地隔离实现，不需要模型密钥或服务器登录。

真实模型是否按提示在受限回合调用 `whaletime_rest`，需要在实际使用中观察；离线测试覆盖提示内容、调用后的记录和边界行为。`.audit/`、`node_modules/` 不属于插件交付文件。

更多说明：[需求与验收场景](doc/requirements.md) · [概要设计](doc/design.md) · [验证记录](doc/verification.md)。
