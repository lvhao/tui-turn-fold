# tui-turn-fold 热路径测量与 10× 提速方案

日期：2026-12-10 · 仓库：`tui-turn-fold` · 分支：`perf/dev-hot-path`（HEAD `3712b94`）
范围：只测量，不改产品代码；新增 `bench/profile-*.ts`，结论待老板选方案。

## 0. 结论

- 单帧 CPU 几乎全部花在两处：**展开态的 action 行每次重建全部工具详情**，以及**每个已结算 bar 每帧重新格式化**。解析、折叠、写终端都可以忽略。
- 工具密集的一轮（35 个调用）里，插件自身约 **0.90 ms/帧**（其中 0.59 ms 是详情），宿主 Markdown 约 0.16–0.8 ms/帧。调用数升到 100 / 300 时，插件变成 **2.1 / 6.9 ms/帧**，占全帧 83% / 95%。
- 方案 A（不动架构）可以把 action 行从 591 µs 降到 ~21 µs（28×），整帧在 ≥100 调用的场景提升 **7–12×**，工具密集场景的 10× 是现实的。
- 纯长回答场景（无工具）天花板由宿主 Markdown 决定：每次 token 都整段重新 lex，0.13 ms/KB/帧。插件层面做到极限也只有 **~1.7×**；要在这个场景拿 10×，必须改 `pi-tui` 的增量 tokenize（方案 B2），否则不可能。
- 外部上限：终端 60 fps（16.7 ms/帧）和实际 I/O 不在我们控制内；10× 只能指 CPU/帧耗时，不能承诺墙钟时间同比缩短。

## 1. 测量环境与方法

| 项 | 值 |
| --- | --- |
| 机器 | Apple M5 Pro，macOS 27.2.1 |
| 运行时 | Bun 1.3.14，TypeScript 7.0.2 |
| 终端宽度 | 120 列 |
| 基线校验 | `bun test` → 64 passed / 0 failed / 238 expect / 14 ms；`bunx tsc --noEmit` → No errors |
| 测量方式 | 每项先 warmup（5–500 次，按成本调整），再跑固定次数取平均；数字为单进程、单次运行的均值，重复运行波动约 ±5–15%（Orca 与其他进程有争抢），报告取中位附近的实测值 |
| 复现 | 所有命令见 §6；脚本都在 `bench/`，无外部依赖 |

两个容易误读的既有数据：

- `bench/hot-path.ts` 的 `frame bar+expand ×3`（5.4 µs/op）和 `tool row`（0.3 µs/op）复用了同一个 view / result 对象，测到的是 **WeakMap memo 命中**，不是流式中的真实成本。保留它作为回归基线，但不能拿它当现状。
- 插件注册的 `assistant-thinking` markdown transformer 返回空串，所以**思考文本不会进入宿主 Markdown 解析**；宿主那 0.13 ms/KB 的成本只作用于最终回答正文。思考再长也不该按这个数字算。

## 2. 分阶段耗时

### 2.1 典型帧：35 个折叠调用、12 段思考、展开态、2 KB 回答、200 个已结算 turn

| 阶段 | 操作 | 耗时/帧 | 占比 | 类型 |
| --- | --- | ---: | ---: | --- |
| 输入解析 | `updateAssistantMessage` | 0.13 µs | 0.01% | CPU |
| 折叠计算 | `resolve(live turn)` | 0.22 µs | 0.02% | CPU |
| 渲染 | `formatTurnLine`（当前 bar） | 2.1 µs | 0.2% | CPU |
| 渲染 | `formatActionRows`（memo 冷） | **591 µs** | **55.6%** | CPU |
| 渲染 | 200 个已结算 bar 的 `formatTurnLine` | **255 µs** | **24.0%** | CPU |
| 渲染 | 宿主 Markdown（2 KB 回答） | 160 µs | 15.1% | CPU |
| 渲染 | `truncateToWidth` + join（40 行） | 0–47 µs | 0–4.4% | CPU |
| 输出 | `writeSync`（/dev/null 对照） | 1 µs | 0.1% | syscall / I/O |
| | **合计** | **≈ 1.01 ms**（含截断开销 1.06 ms） | | |

流式期间每一帧都是 memo 冷：`viewDeps` 里包含 `thoughts.at(-1)`，思考正文每来一个 token 就变，`formatActionRows` 必然重算。`truncate+join` 只在行文本变化时跑（`clickableRows` 按整块 key 缓存），实际每秒约一次，摊薄后 <1 µs/帧。

### 2.2 调用数放大（同一轮，展开态）

| 折叠调用数 | action 行 | 整帧（含 200 bar + 2 KB 回答） | 插件占比 |
| ---: | ---: | ---: | ---: |
| 35 | 0.62 ms | 1.04 ms | 84% |
| 100 | 2.12 ms | 2.54 ms | 93% |
| 300 | 6.90 ms | 7.32 ms | 98% |

5 个展开中的折叠同时在场：**3.33 ms/帧**。折叠关闭（collapsed）时同场景只要 7–13 µs/帧，差别全部来自 `formatActionRows`。

### 2.3 详情构建是 action 行的全部

| 测量 | 耗时 |
| --- | ---: |
| `formatActionRows` 冷（35 调用，含详情） | 591 µs |
| `formatActionRows` 只建 label（同样 35 调用） | **21 µs** |
| `formatActionRows` memo 命中 | 0.09 µs |
| `formatToolResult` read 200 行 | 19.5 µs |
| `formatToolResult` edit 400 行 diff | 38.8 µs |
| `formatToolResult` bash 50 行 | 0.1 µs（bash 不出详情） |

30 个 read × 19.5 µs ≈ 585 µs，正好等于整个 `formatActionRows` 的成本。也就是说：**每一帧都在为所有工具生成完整的详情文本，而用户通常一个详情都没展开，生成完直接丢掉。**

### 2.4 宿主 Markdown（对照，不在本仓库）

同一段回答正文以 4 个 token/帧流式追加，每帧 `setText + render`：

| 文本大小 | ms/帧 | 整段流式 CPU | 冷解析一次 |
| ---: | ---: | ---: | ---: |
| 4 KB | 0.30 | 44 ms | 0.9 ms |
| 10 KB | 0.80 | 288 ms | 1.6 ms |
| 20 KB | 1.61 | 1151 ms | 4.3 ms |
| 40 KB | 4.52 | 6434 ms | 10.0 ms |
| 64 KB | 7.71 | 17561 ms | 14.8 ms |
| 100 KB | 13.03 | 46321 ms | 24.4 ms |

原因在 `pi-tui` 的 `Markdown.render()`：`setText()` 每次清空缓存，render 里 `markdownParser.lexer(normalizedText)` 对**整段文本**重新 lex；`blocks` 复用只省了样式与换行，不省 tokenize。插件自己的 markdown transformer（一条正则 + 一次 includes）实测增加 0–5%，在噪声内。

### 2.5 单 token 路径

`message_update` 全处理器（解析 + 状态更新）**5.0–5.8 µs/token**；其中插件解析 0.13 µs、resolve 0.22 µs。相对 16.7 ms 帧预算可忽略，瓶颈不在“每来一个 token 做了什么”，而在“每帧把整棵可见树重算了一遍”。

## 3. 根因

1. **详情提前构建**：`src/format.ts:354` `formatActionRows` 在 memo 冷时对每个 call 调 `expandedCallRows` → `formatToolResult({expanded:true})`，生成完整详情；`src/index.ts:122-131` 只有在 `detailOpen` 时才把详情写进行，其余全部丢弃。
2. **memo 每 token 必失效**：`src/format.ts:241` 的 `viewDeps` 含 `thoughts.at(-1)`、`calls.at(-1)` 等完整对象/字符串，流式期间持续变化；而 label 只依赖 call 的 `name/label` 和思考首行。
3. **每帧重算所有 bar**：`src/index.ts:261` 的 summary 和 `src/index.ts:276` 的 duration entry 每帧都调 `formatTurnLine`，没有 memo；500 个已结算 turn 就是 579 µs/帧。
4. **输出截断**：`src/index.ts:67` `clickableRows` 只在 key 变化时截断，已经够用；`truncate+join` 是次要成本。
5. **宿主整段重 lex**：`pi-tui` 的 Markdown 每次 `setText` 清缓存，流式文本是 O(n)/token → O(n²)/轮；与插件无关，但纯回答场景下它会成为天花板。

## 4. 方案 A：低风险，不动架构

目标：保持现有组件结构与视觉，去掉重复工作。

| # | 改动 | 位置 | 预计收益 | 风险 |
| --- | --- | --- | --- | --- |
| A1 | action 行拆成 `label`（每帧）+ `detail`（仅展开时按需构建），detail 按 call id/result 缓存 | `src/format.ts:354`、`src/index.ts:122` | action 行 591 → ~21 µs（28×）；展开帧 0.62 → ~0.06 ms | 低；输出必须逐字节等价，需快照测试 |
| A2 | 收窄 memo 依赖：label 只依赖 call 数/最后 call 的 name+label、`thoughts.length` + 最后一段思考首行 | `src/format.ts:241` | 流式期间从“每 token 重建”变为“首行变化才重建”，~21 µs/帧封顶 | 低；需覆盖思考首行变化、工具切换 |
| A3 | `formatTurnLine` 按 view + 关键状态 memo（settled view 是稳定对象） | `src/format.ts:257` | 200 bar 255 → ~15 µs；500 bar 579 → ~30 µs | 低；live bar 的秒级时间要进 key |
| A4 | `formatToolResult` 按 result 对象做 WeakMap 缓存（展开/收起重复点不重算） | `src/format.ts:484` | 重复展开 38 µs → ~0 | 低；result 对象不可变即可 |
| A5 | `syncEntries` 复用 Set，避免每次 `new Set` | `src/session.ts` | <2 µs/帧 | 低 |

合并后估算（含宿主不变部分）：

| 场景 | 现状 | 方案 A 后 | 提升 |
| --- | ---: | ---: | ---: |
| 35 调用 + 2 KB 回答 | 1.04 ms | ~0.25 ms | 4.2× |
| 100 调用 + 2 KB 回答 | 2.54 ms | ~0.35 ms | 7.3× |
| 300 调用 + 2 KB 回答 | 7.32 ms | ~0.65 ms | 11.3× |
| 5 个展开折叠 | 3.33 ms | ~0.30 ms | 11× |
| 纯长回答 10 KB、无工具 | 0.80 ms | ~0.80 ms | 1.0× |

工作量：1–2 天（含测试），改动约 150–250 行，全在插件内，无协议/API 变化。回归面：折叠展开/收起的渲染结果、思考首行变化、live 计时、`detailIds` 索引在调用列表变化时的稳定性。

## 5. 方案 B：激进，重构成增量渲染

| # | 改动 | 收益上限 | 代价 / 风险 |
| --- | --- | --- | --- |
| B1 | 插件侧行级缓存：每个 entry 缓存最终 ANSI 行数组 + generation，只有脏尾行重建；渲染直接返回缓存 | 插件成本 → ~10 µs/帧（O(1)） | 中；缓存失效点多（宽度、主题、展开状态、详情开关），容易出“显示不更新”类 bug |
| B2 | 改 `pi-tui` Markdown：保留 lexer 状态，只 tokenize 追加的后缀 / 重 lex 最后一个未闭合块 | 0.13 ms/KB/帧 → ~0.01 ms/KB；10 KB 回答 0.80 → ~0.1 ms，整帧可进 0.2 ms | 高；需要 fork 或上游 PR，fence/list/table/引用链接的边界正确性回归面大，升级要持续跟 |
| B3 | 助手正文不用完整 Markdown，改用轻量行渲染 | 文本成本 ~10× | 高；丢失代码高亮/表格/列表语义，不建议 |

B 的定位：B1 是 A 的自然延伸，单独做收益有限（A1 之后插件已经不是瓶颈）；B2 是纯回答场景唯一能到 10× 的路径，但不在本仓库范围内，需要老板决定是否维护 `pi-tui` fork/上游补丁。

## 6. 10× 可行性判断

- **工具密集 turn（≥100 折叠调用）**：方案 A 即可到 **7–12×**；300 调用时约 11×。这个场景 10× 现实，且不需要改宿主。
- **5 个展开折叠同时在场**：A 约 11×，现实。
- **35 调用 + 短回答**：A 后 ~0.25 ms/帧，已远低于 16.7 ms 帧预算；相对提升 4×，但用户大概率感知不到差别（本来就没掉帧）。继续追 10× 只能靠 B2 把宿主 0.16 ms 也压掉一半，收益主要是 CPU/电量而非流畅度。
- **纯长回答（10–100 KB）**：插件侧无论怎么优化都只有 ~1×；宿主 0.8–13 ms/帧是硬顶。**10× 不可能**，除非做 B2。现实目标是先把 10 KB 回答从 0.8 ms/帧降到 0.1 ms/帧。
- **外部瓶颈**：60 fps 是硬上限，`writeSync` 1 µs、解析/折叠 <1 µs，都不是问题；进程启动不在热路径。所谓“10×”应定义为 **CPU/帧**，不是墙钟时间。

## 7. 复现命令

```sh
cd /Users/lvhao/orca/workspaces/tui-turn-fold/dev-perf-hot-path
bun --version                 # 1.3.14
bun test                      # 64 pass / 0 fail，基线
bunx tsc --noEmit             # No errors

bun bench/hot-path.ts         # 既有基线（注意：frame/tool 两项是 memo 命中）
bun bench/profile-stages.ts   # 解析/折叠/格式化/输出 分项
bun bench/profile-host.ts     # 宿主 Markdown 流式成本（4–100 KB）
CALLS=35  THOUGHTS=12 bun bench/profile-e2e.ts
CALLS=100 THOUGHTS=12 bun bench/profile-e2e.ts
CALLS=300 THOUGHTS=12 bun bench/profile-e2e.ts
```

`profile-e2e.ts` 用假 pi 宿主跑真实 handler 与真实 entry renderer：构造一轮 35 个调用（30 个 read × 200 行结果、5 个 bash）、12 段思考，逐帧调用 `message_update`（改最后一个思考字符，强制 memo 失效）后 `render(120)`；`CALLS`/`THOUGHTS` 控制规模。`profile-host.ts` 的“每帧”是 `setText + render` 一次，按 4 token/帧换算；“整段流式 CPU”= 帧数 × 每帧成本。

## 8. 备注

- 本轮未改任何产品代码、未 push、未动 `main` 和 `refactor/ledger`。
- 新增文件：`bench/profile-stages.ts`、`bench/profile-e2e.ts`、`bench/profile-host.ts`。
- 报告里的每个数字都能由 §7 的命令复现；`bench/hot-path.ts` 的旧数字仅作回归对照。
