# 前端体验优化与知识星图重做记录（2026-09-01）

> 目的：防止文档漂移——把这次动的东西、踩的坑、为什么这么做，全部固化到仓库里，和代码一起进版本库。

## 一、本次做了什么

### 1. 摘要提速（项目页）
- `src/utils/releaseFingerprint.ts`（新增）：按「最近版本 tag 集 + 最近提交 message 集」生成确定性指纹。
- `src/services/projectTracker.ts`：新增 `readReleaseNotes / writeReleaseNotes`（CacheStore 键 `release-notes-<repo>`）。
- `src/views/projectPage.ts`：
  - `loadReleaseNotes`：缓存命中→秒出；未命中→单飞去重 + 受限并发池生成；失败→保留本地片段 + 行内重试。
  - `renderNewBlock`：折叠零 LLM、首展才生成；本地版本行先行。
  - `enqueueSummary` 由全局串行队列改为并发 ≤2 的池。
  - 展开状态 `expandedRepos` 跨重渲染保留。
- 测试：`tests/releaseFingerprint.test.ts`（新增，4 例）。

### 2. 项目页加载体验
- `loadBoard` 重构（`projectPage.ts`）：缓存先行（无旧看板才显示轻量占位）；失败时保留旧看板 + 错误条 + 重试按钮，不再整页空白。

### 3. 知识星图 → 按用户要求改为纯静态版
- `src/views/graphCanvas.ts` 重写：删除全部力导向/物理/微吸收/过渡动画/常驻 rAF 循环；布局一次性确定性计算（按类型分圈、组内按度数排序）；仅保留悬停高亮+提示、点击打开、搜索定位、拖拽单节点（松手原地停）；「重排」按钮=瞬时重画。
- `src/utils/graphLayout.ts`（新增）：`graphSignature`（节点/边集合的确定性指纹）+ `deterministicInitialPositions`（确定性环形布局）。
- `src/utils/graphSettle.ts`：曾新增，静态化后已删除。
- 测试：`tests/graphSignature.test.ts`（新增，4 例）。

## 二、遇到的问题与根因（重点，防止再踩）

### 问题 1：图谱「空白」
- 根因：图谱页只在插件视图初始化时渲染一次（`AgentDashboardView.ts` 调用 `renderGraphPage`），canvas 闭包**冻结**当时的 `lifecycle.getGraphData()` 结果；若那一刻知识库索引未就绪，节点为 0，之后数据来了也不会带新数据重画。
- 结论：这是「一次性快照」结构性缺陷，与静态/动态无关；需要「数据就绪后再渲染 + 数据变更重绘」机制。

### 问题 2：节点叠成一团、连线乱
- 根因：手写「按类型分圈」布局，容器固定 500px 高（styles.css `.agent-dashboard-graph-container`），无视口/缩放/标签密度控制；几百节点×上千边必然溢出。
- 结论：需要成熟的布局能力（力导向/聚合 + 缩放视口 + 按缩放级别画标签）——这正是 Obsidian 原生图谱/成熟插件多年打磨的部分。

### 问题 3：打开/移动时闪烁、卡顿
- 根因：每次 `pointermove` 都全量 `clearRect` + 重画全部边。
- 结论：需要离屏缓存主图 + 只重绘 hover 层的分层渲染。

### 方法论教训
- 在无真机、无法验证像素的情况下反复盲改 canvas 渲染，只能验证「能编译」，验证不了「屏幕长什么样」——这是连续翻车的根本原因。
- 应优先解决数据链路/布局容量/渲染成本等根因，而不是先追求动效曲线。
- 涉及视觉的功能改动，必须先建立「真机反馈闭环」（每版由用户在真实 Obsidian 里验收）再迭代。

## 三、结论与后续建议

- 静态化只消除了「自运动」类缺陷（布局动画/回弹/常驻循环），**不能**解决空白、叠团、闪烁（根因见上）。
- 专业建议（供决策）：
  - **X（推荐）**：把「知识星图」页改为「打开 Obsidian 原生图谱视图」入口（`obsidian.d.ts` 提供 `getLeavesOfType('graph')`；命令方式 `graph:open` 需真机验证 ID）。零自绘 canvas，天然消除三类问题。
  - **Y（嵌入式重写）**：若必须保留页内图，需按「数据就绪重绘 + 成熟布局/视口缩放 + 标签分级 + 离屏分层渲染」重写，并接受真机联调 N 轮。
  - 不做「仅改静态」当作终点的误判。

## 四、验证与交付状态

- `npm test`：**158/158** ✅（新增指纹 4 + 签名 4）
- `npm run lint`：0 errors / 61 warnings（与基线一致）✅
- `npm run build`：exit 0 ✅
- 运行实例（deploy）已同步：`E:\TT\workbuddy工作\2026-08-08-12-17-00\deploy`，备份见 `backup-before-ux-*`、`backup-before-static-graph-*`
- 可审阅补丁：`F:\TT\Documents\DeepSeek\墨忆台本地线体验优化.patch`

## 五、提交与分支说明

- 本地工作树全部改动（含此前未提交内容）已在本次 commit 中入库，避免文档/代码漂移。
- 由于本地（graphCanvas 自绘架构）与 GitHub main（`41769e4`，Cytoscape 图谱重构 + PR #4-6）**分叉**，本次 push 到**新分支**而非 main，未 force push、未覆盖远程历史。
- main 的后续合并方式需单独决策（rebase/merge 冲突大，图谱架构互斥；或另立分支长期维护）。
