# 前端体验优化与知识星图合并记录（2026-09-01）

> 目的：防止文档漂移——把这次动的东西、踩的坑、为什么这么做，全部固化到仓库里，和代码一起进版本库。

## 〇、最终决策（以本节为准）

- **知识星图：采用 GitHub main 的动态 Cytoscape 版**（src/views/knowledgeGraph/，含 cytoscapeView.ts / layoutSettings.ts / stylesheet.ts + src/application/graphTypes.ts + cytoscape-cola 依赖）。
- **其余一切：保持本地实现**（摘要提速、项目页加载体验、emil 前端修复、本地未跟踪的用户功能代码等全部保留）。
- 本地旧的手写 canvas 静态图（graphCanvas.ts / graphForceLayout.ts / graphLayout.ts）已**删除**，相关测试（graphSignature.test.ts）一并删除。
- 原因：用户反馈静态图仍存在空白/叠团/闪烁，手写 canvas 无法低成本解决（见「问题与根因」），改用成熟 Cytoscape 布局 + 视口缩放 + 标签分级。

## 一、本次做了什么

### 1. 摘要提速（项目页，保留本地实现）
- src/utils/releaseFingerprint.ts（新增）：按「最近版本 tag 集 + 最近提交 message 集」生成确定性指纹。
- src/services/projectTracker.ts：新增 readReleaseNotes / writeReleaseNotes（CacheStore 键 release-notes-<repo>）。
- src/views/projectPage.ts：
  - loadReleaseNotes：缓存命中→秒出；未命中→单飞去重 + 受限并发池生成；失败→保留本地片段 + 行内重试。
  - renderNewBlock：折叠零 LLM、首展才生成；本地版本行先行。
  - enqueueSummary 由全局串行队列改为并发 ≤2 的池。
  - 展开状态 expandedRepos 跨重渲染保留。
- 测试：tests/releaseFingerprint.test.ts（新增，4 例）。

### 2. 项目页加载体验（保留本地实现）
- loadBoard 重构（projectPage.ts）：缓存先行（无旧看板才显示轻量占位）；失败时保留旧看板 + 错误条 + 重试按钮，不再整页空白。

### 3. 知识星图：GitHub main 动态 Cytoscape 版（最终采用）
- 从 origin/main（41769e4，Cytoscape 图谱重构 + PR #4-6）取出图谱相关文件：
  - src/views/knowledgeGraph/cytoscapeView.ts、layoutSettings.ts、stylesheet.ts
  - src/application/graphTypes.ts、src/types/cytoscape-cola.d.ts
  - 依赖：cytoscape、cytoscape-cola
- 本地旧实现删除：src/views/graphCanvas.ts、src/views/graphForceLayout.ts、src/utils/graphLayout.ts、tests/graphSignature.test.ts（以及远程专属、依赖本地缺失字段的 tests/graphData.test.ts）。
- 接线：AgentDashboardView.ts 的图谱页/预览均改用 createKnowledgeGraph；数据走本地索引 → 视图层适配（本地索引无 stub，stubCount: 0 映射），不改本地索引层。
- 样式：styles.css 图谱区改为远程 Cytoscape 版样式（保留本地 emil 修复：:active 按压、hover 门控、reduced-motion、transition 等）。

## 二、遇到的问题与根因（重点，防止再踩）

### 问题 1：图谱「空白」
- 根因：图谱页只在插件视图初始化时渲染一次，canvas 闭包**冻结**当时的 getGraphData() 结果；若那一刻知识库索引未就绪，节点为 0，之后数据来了也不会带新数据重画。
- 结论：这是「一次性快照」结构性缺陷。Cytoscape 版通过「数据就绪后再渲染 + 数据变更重绘」机制规避。

### 问题 2：节点叠成一团、连线乱
- 根因：手写「按类型分圈」布局，容器固定高度，无视口/缩放/标签密度控制；几百节点×上千边必然溢出。
- 结论：需要成熟布局能力（力导向/聚合 + 缩放视口 + 按缩放级别画标签）。Cytoscape + cola 布局正是成熟方案。

### 问题 3：打开/移动时闪烁、卡顿
- 根因：每次 pointermove 都全量 clearRect + 重画全部边。
- 结论：Cytoscape 自带分层渲染与脏矩形更新，规避手写 canvas 的重复全量重绘。

### 方法论教训
- 在无真机、无法验证像素的情况下反复盲改 canvas 渲染，只能验证「能编译」，验证不了「屏幕长什么样」——这是连续翻车的根本原因。
- 应优先解决数据链路/布局容量/渲染成本等根因，而不是先追求动效曲线。
- 涉及视觉的功能改动，必须先建立「真机反馈闭环」（每版由用户在真实 Obsidian 里验收）再迭代。

## 三、验证与交付状态

- npm run build（tsc + esbuild production）：exit 0 ✅
- npm test：**154/154** ✅（指纹 4 + 原有基线；静态图相关测试已随源码删除）
- npm run lint：0 errors / 65 warnings（与合并前基线一致，未新增）✅
- 运行实例（deploy）已同步：E:/TT/workbuddy工作/2026-08-08-12-17-00/deploy，备份见 backup-before-graph-cytoscape-*
- 同步内容：deploy/main.js + styles.css + manifest.json

## 四、提交与分支说明

- 本次改动（含图谱切换 + 上述优化）已提交并推送。
- 由于本地（原 graphCanvas 自绘架构）与 GitHub main（Cytoscape 图谱重构）**分叉**，本次 push 到**新分支/更新分支**而非 main，未 force push、未覆盖远程历史。
- main 的后续合并方式需单独决策（rebase/merge 冲突大，图谱架构已统一为 Cytoscape，后续可考虑以 main 为准对齐）。
