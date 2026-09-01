# GitHub 项目追踪链路硬化设计

## 背景

当前插件的 GitHub 项目追踪已经具备仓库信息、版本、提交、Issue/PR、增量看板、中文摘要和 Vault 沉淀能力，但抓取、基线消费和展示状态耦合在一起。自动检查可能提前消费用户尚未查看的增量；网络失败会被写成新鲜的空快照；看板存在异步 generation/busy 竞态；摘要缓存只按版本号判断；部分输入和生成输出缺少安全边界。

本阶段只处理 GitHub 追踪链路及其直接依赖，目标是修复高风险正确性、性能、错误处理、安全和测试缺口。现有设置字段、缓存 JSON 结构、项目日志的可读内容和公开构造调用保持兼容；新增字段均为可选，旧数据可以继续读取。

## 范围

包含：

- `src/application/githubTracker.ts` 的仓库解析、API 数据解析、增量 identity、stale 所需活动时间、摘要输入和 Markdown/YAML 转义。
- `src/services/projectTracker.ts` 的 GitHub 请求、缓存回退、按仓库 single-flight、分项错误处理和基线推进策略。
- `src/utils/releaseFingerprint.ts`、`src/services/projectReportService.ts` 和 `src/views/projectPage.ts` 的摘要缓存、Issue-only 展示、刷新状态、文件路径和沉淀新鲜度。
- 项目追踪相关的数据归一化和设置边界。
- 纯函数、ProjectTracker、ProjectReportService 和看板异步状态的回归测试。

不包含：

- 本阶段不重构全局持久化双写、密钥文件、通用写入门禁、聊天、研究、图谱或 Memory；这些作为后续阶段单独处理。
- 不引入新的第三方依赖，不改变 GitHub API 的公开来源，不自动迁移或删除用户现有日志。

## 架构

### GitHub 客户端端口

`ProjectTracker` 依赖最小的请求端口，而不是直接依赖 `requestUrl`。默认适配器仍调用 Obsidian `requestUrl`，并负责 GitHub URL、请求头和 HTTP 状态映射。测试通过构造参数注入 fake client，因此网络状态和响应 schema 可以在 Node 测试中确定性复现。现有 `(cache, settings)` 构造方式继续可用，客户端为可选参数。

缓存通过结构化 key 读写。仓库 key 使用大小写不敏感的 owner/repo identity，并拒绝空段、`.`、`..`、分隔符和非法字符；显示用的 repo 文本保留首次合法输入。设置归一化阶段过滤非法值并按 identity 去重，避免重复 API 请求、缓存覆盖和日志文件碰撞。

### 抓取和基线

`refresh` 对基础信息、releases、commits、issues 分项处理。成功项保留；失败项产生可见诊断并优先合并最近一次成功数据。没有成功数据时返回错误状态，但不将错误快照写成新鲜缓存。响应不是预期 schema 时视为失败，不能推进基线。

`ProjectTracker` 维护按 repo 的 in-flight Promise。相同 repo 的并发检查共享一次抓取和基线更新；不同 repo 仍允许有限并发。`checkAll` 隔离单项目错误，尽量返回其他项目结果。

基线继续读取旧的 `lastSeenAt`、`knownReleaseTags`、`seenCommits`、`seenIssues` 和 `starHistory`。增加可选 `lastActivityAt`：成功检查时用活动项中最新的有效时间更新它，无活动时保留旧值。stale 判定优先使用 `lastActivityAt`，旧数据回退 `lastSeenAt`。

检查操作区分“抓取”和“消费”：手动看板检查默认推进展示基线；自动轮询和自动日报只刷新快照，不推进待展示增量。这样后台任务不会让用户打开看板时看不到 NEW。若 API 返回窗口不完整，则不把窗口外活动标记为已见；保留当前实现的请求上限并在 UI/错误诊断中明确其有限窗口，后续阶段再引入分页/时间游标。

## 看板与摘要

- 看板 generation 以 view/host 为边界，busy 状态始终在同一个 host 上设置和清理；重复刷新共享 in-flight 或可靠返回，不会永久卡住。
- 有缓存时先渲染旧内容再后台刷新；失败显示错误条、重试入口和卡片错误状态，不把失败误显示成 0 stars/无更新。
- `releaseFingerprint` 覆盖影响提示词的 release、commit、issue、描述和活动时间字段，使用稳定序列化和正确的 32 位乘法；缓存 key 还包含提示版本/模型版本常量，避免提示词修复后继续命中旧结果。
- `loadVsSummary` 和 `loadReleaseNotes` 按 repo+fingerprint single-flight，统一经过并发上限队列；模型失败只展示本地 fallback，不写成功缓存。
- 无 release 的仓库按 commit/Issue 渲染 NEW；Issue-only 项目不再显示空的“版本更新”块。
- 项目日志文件使用稳定、无碰撞的路径编码；写入前兼容读取旧的 `owner-repo.md`，新索引只生成安全的新路径。沉淀笔记在快照过期时强制重新检查。

## 安全和输出完整性

- GitHub 字段进入模型提示词前做字段级长度限制和总长度预算，使用明确的“不可信外部数据”分隔，不把仓库文本当作指令。
- 版本说明解析只接受快照中存在的 release tag、合法日期和有限长度摘要；异常行丢弃，不缓存空或幻觉结果。
- 生成项目日志中的 repo、group、series、folder、标题和 URL 使用现有转义函数或安全链接构造；拒绝路径穿越和 Markdown 链接分隔符。
- API 错误信息不包含 token；仓库输入不会进入任意 Vault/cache 路径。

## 测试和验收

新增测试覆盖：

1. repo 输入拒绝 `.`/`..`、空段、非法字符，并对大小写重复去重。
2. 完整 commit identity 和 Issue/PR URL identity 不碰撞；坏 schema 不推进基线。
3. 错误后下一次非 force 检查会重新请求，并保留最近成功快照。
4. 分项 endpoint 失败、单项目失败隔离、同 repo 并发 single-flight。
5. 自动检查不消费展示增量；`lastActivityAt` 驱动 stale，旧基线仍兼容。
6. 摘要指纹随 release body、commit SHA、Issue identity 变化而失效；失败结果不落成功缓存。
7. Issue-only NEW 数据非空、项目文件名无碰撞、Markdown/YAML 输出安全。
8. 看板 busy/generation 竞态回归，确保第二次刷新仍会执行检查。

验收命令：`npm test`、`npm run build`、`npm run lint`。现有测试不得回归；lint 的既有 warning 在后续阶段单独清理，不因本阶段扩大无关改动。

## 后续阶段

第二阶段处理通用写入/持久化双写、密钥读写、路径门禁、CAS/并发写和 runtime 生命周期；第三阶段处理聊天并发与超时、研究取消/重试、图谱 popout/resize、Memory 发布入口、全局隐私范围和真实 Obsidian smoke test。每阶段独立设计、测试和验收。
