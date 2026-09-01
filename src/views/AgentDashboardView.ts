import { ItemView, Notice, normalizePath, requestUrl, setIcon, TFile } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import type {
	DashboardAction,
	DashboardData,
	DashboardTask,
	RepoSnapshot,
	TaskStatus,
} from '../data/dashboardTypes';
import { DASHBOARD_ACTIONS, WORKBENCH_DIRS } from '../data/dashboardTypes';
import { AgentActionService, showActionError } from '../services/agentActionService';
import { ChatService } from '../services/chatService';
import { DashboardService } from '../services/dashboardService';
import { ProjectTracker } from '../services/projectTracker';
import { ProjectReportService } from '../services/projectReportService';
import {
	formatDashboardActionMessage,
	matchesDashboardQuery,
	toDateKey,
} from '../services/dashboardMath';
import { InboxIngestModal } from '../ui/InboxIngestModal';
import { ImageUnderstandModal } from '../ui/ImageUnderstandModal';
import { VisionService } from '../services/visionService';
import { createRequestContext, type RequestContext } from '../application/requestContext';
import { SearchService } from '../services/searchService';
import { createKnowledgeGraph, type KnowledgeGraphController } from './knowledgeGraph/cytoscapeView';
import { renderChatPage } from './chatPage';
import { renderProjectTracker, generateProjectReport, type ProjectPageHost, type ProjectBoardState, DEFAULT_PROJECT_BOARD_STATE } from './projectPage';
import { renderWorkbench, type WorkbenchPageHost } from './workbenchPage';
import { renderWikiPage } from './wikiPage';
import { renderMaterialsPage } from './materialsPage';
import { renderContentPage } from './contentPage';
import type { ContentDraftService } from '../services/contentDraftService';
import type { AuditRecord, Proposal, SearchResult } from '../application/contracts';
import type { PersistenceRuntimeStatus } from '../application/persistenceContracts';
import { IndexLifecycleService } from '../services/indexLifecycleService';
import { ResearchService } from '../services/researchService';
import { MemoryPublishService } from '../services/memoryPublishService';
import { PatrolService } from '../services/patrolService';
import type { WorkbenchWriteService } from '../services/workbenchWriteService';
import { ProposalService } from '../services/proposalService';
import { ApprovalService } from '../services/approvalService';
import { ProposalApplyService } from '../services/proposalApplyService';
import { OrganizeService } from '../services/organizeService';
import {
	changeKindLabel,
	persistenceBanner,
	proposalActions,
	proposalStatusLabel,
	zoneLabel,
} from './proposalViewState';

export const VIEW_TYPE_AGENT_DASHBOARD = 'agent-dashboard-view';

/** 每日热点条目。 */
interface HotItem {
	rank: number;
	title: string;
	desc: string;
	category: string;
	source: string;
	heat: string;
	detail: string;
}

/** Read-only audit query surface injected by the runtime. */
export interface AuditQueryPort {
	listRecent(limit: number, context: RequestContext): Promise<AuditRecord[]>;
}

const NAV_ITEMS = [
	{ label: '总览', icon: 'layout-dashboard' as const, target: 'agent-dashboard-overview' },
	{ label: '知识库', icon: 'library' as const, target: 'agent-dashboard-knowledge' },
	{ label: 'Wiki 层', icon: 'layers' as const, target: 'agent-dashboard-wiki' },
	{ label: '素材层', icon: 'folder' as const, target: 'agent-dashboard-materials' },
	{ label: '知识星图', icon: 'sparkles' as const, target: 'agent-dashboard-graph' },
	{ label: '任务与计划', icon: 'list-checks' as const, target: 'agent-dashboard-workbench' },
	{ label: '研究', icon: 'search-check' as const, target: 'agent-dashboard-research' },
	{ label: '内容中心', icon: 'clipboard-list' as const, target: 'agent-dashboard-content' },
	{ label: '项目追踪', icon: 'github' as const, target: 'agent-dashboard-agents' },
	{ label: '每日热点', icon: 'flame' as const, target: 'agent-dashboard-hot' },
	{ label: '对话', icon: 'message-square' as const, target: 'agent-dashboard-chat' },
	{ label: '设置', icon: 'settings-2' as const, target: null },
];

const STATUS_LABELS: Record<TaskStatus, string> = {
	todo: '待办',
	doing: '进行中',
	done: '已完成',
};

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const DISPLAY_NAME = 'TT';

export class AgentDashboardView extends ItemView {
	private data: DashboardData | null = null;
	private refreshPromise: Promise<boolean> | null = null;
	private refreshTimer: number | null = null;
	private lifecycleToken = 0;
		private isClosed = true;
		private pageEntranceTimer: number | null = null;
	private runningAction: string | null = null;
	private searchQuery = '';
	private taskListEl: HTMLElement | null = null;
	private feedListEl: HTMLElement | null = null;
	private taskFilterEmptyEl: HTMLElement | null = null;
	private feedFilterEmptyEl: HTMLElement | null = null;
	private knowledgeResultsEl: HTMLElement | null = null;
	private knowledgeStatusEl: HTMLElement | null = null;
	private knowledgeQuery = '';
	private knowledgeSearchVersion = 0;

private liveLabelEl: HTMLSpanElement | null = null;
		private syncTimeEl: HTMLSpanElement | null = null;
		private sidebarSyncEl: HTMLSpanElement | null = null;
		private activeViewLabelEl: HTMLSpanElement | null = null;
		private feedbackEl: HTMLSpanElement | null = null;
		private runLogEl: HTMLElement | null = null;

		private pageMap: Record<string, HTMLElement> = {};
		private activePage = 'agent-dashboard-overview';

		private readonly dashboard: DashboardService;
	private readonly actionService: AgentActionService;
	private readonly searchService: SearchService;
	private readonly lifecycle: IndexLifecycleService;
	private readonly proposals: ProposalService;
	private readonly approvals: ApprovalService;
	private readonly applyService: ProposalApplyService;
	private readonly persistence: PersistenceRuntimeStatus;
	private readonly organize: OrganizeService;
	private readonly audit: AuditQueryPort;
	private readonly projectTracker: ProjectTracker;
	private readonly projectReport: ProjectReportService;
	private readonly visionService: VisionService;
		private readonly researchService: ResearchService;
		private readonly memoryPublish: MemoryPublishService;
		private readonly patrolService: PatrolService;
		private readonly chatService?: ChatService;
		private readonly workbenchWrite: WorkbenchWriteService;
		private readonly contentDraft: ContentDraftService;
		private readonly openProjectSettings: () => void;

	private workbenchStatusEl: HTMLElement | null = null;
	private projectListEl: HTMLElement | null = null;
	private projectSnapshots: RepoSnapshot[] | null = null;
	private projectTrackerBusy = false;
	private projectBoardState: ProjectBoardState = { ...DEFAULT_PROJECT_BOARD_STATE };
	private persistenceBannerEl: HTMLElement | null = null;
	private workbenchErrorEl: HTMLElement | null = null;
	private proposalListEl: HTMLElement | null = null;
	private auditListEl: HTMLElement | null = null;
	private workbenchToken = 0;
	private organizeBusy = false;
	private chatMessagesEl: HTMLElement | null = null;
	/** 项目追踪：AI 中文摘要现在持久化到 CacheStore（按仓库名）。 */
	/** 知识星图 Cytoscape 控制器：懒加载（首次切到星图页才创建）。 */
	private graphController: KnowledgeGraphController | null = null;
	/** 星图页画布挂载点（renderGraphPageShell 创建，ensureGraph 消费）。 */
	private graphCanvasHost: HTMLElement | null = null;
	/** 星图页搜索框（静态骨架的一部分，ensureGraph 时接上）。 */
	private graphSearchInput: HTMLInputElement | null = null;
	/** 图数据按索引版本缓存：索引没变就不重算。 */
	private graphDataCache: { version: number; data: import('../application/graphTypes').GraphData } | null = null;
	/** 主页图谱预览缩略图控制器。 */
	private graphPreviewController: KnowledgeGraphController | null = null;
	/** 统计刷新回调（ensureGraph 数据变化时更新）。 */
	private graphStatsUpdater: ((c: { nodeCount: number; edgeCount: number; stubCount: number }) => void) | null = null;
	private graphZoomLabel: HTMLSpanElement | null = null;

constructor(
			leaf: WorkspaceLeaf,
			dashboard: DashboardService,
			actionService: AgentActionService,
			searchService: SearchService,
			lifecycle: IndexLifecycleService,
			proposals: ProposalService,
			approvals: ApprovalService,
			applyService: ProposalApplyService,
			persistence: PersistenceRuntimeStatus,
			organize: OrganizeService,
			audit: AuditQueryPort,
			projectTracker: ProjectTracker,
			projectReport: ProjectReportService,
			visionService: VisionService,
			researchService: ResearchService,
			memoryPublish: MemoryPublishService,
			patrolService: PatrolService,
			chatService: ChatService | undefined,
			workbenchWrite: WorkbenchWriteService,
			contentDraft: ContentDraftService,
			openProjectSettings: () => void,
		) {
			super(leaf);
			this.dashboard = dashboard;
			this.actionService = actionService;
			this.searchService = searchService;
			this.lifecycle = lifecycle;
			this.proposals = proposals;
			this.approvals = approvals;
			this.applyService = applyService;
			this.persistence = persistence;
			this.organize = organize;
			this.audit = audit;
			this.projectTracker = projectTracker;
			this.projectReport = projectReport;
			this.visionService = visionService;
			this.researchService = researchService;
			this.memoryPublish = memoryPublish;
			this.patrolService = patrolService;
			this.chatService = chatService;
			this.workbenchWrite = workbenchWrite;
			this.contentDraft = contentDraft;
			this.openProjectSettings = openProjectSettings;
		}

	getViewType(): string {
		return VIEW_TYPE_AGENT_DASHBOARD;
	}

	getDisplayText(): string {
		return '智能体工作台';
	}

	getIcon(): string {
		return 'layout-dashboard';
	}

	protected async onOpen(): Promise<void> {
		this.isClosed = false;
		this.lifecycleToken += 1;
		this.render();
		await this.refresh();
	}

	protected onClose(): Promise<void> {
		this.isClosed = true;
		this.lifecycleToken += 1;
		this.graphController?.dispose();
		this.graphController = null;
		this.graphPreviewController?.dispose();
		this.graphPreviewController = null;
		this.clearRefreshTimer();
		this.refreshPromise = null;
		if (this.pageEntranceTimer !== null && this.containerEl.ownerDocument.defaultView) {
			this.containerEl.ownerDocument.defaultView.clearTimeout(this.pageEntranceTimer);
			this.pageEntranceTimer = null;
		}
		this.contentEl.empty();
		this.data = null;
		this.liveLabelEl = null;
		this.syncTimeEl = null;
		this.sidebarSyncEl = null;
		this.activeViewLabelEl = null;
		this.feedbackEl = null;
		this.taskListEl = null;
		this.feedListEl = null;
		this.taskFilterEmptyEl = null;
		this.feedFilterEmptyEl = null;
		this.knowledgeResultsEl = null;
		this.knowledgeStatusEl = null;
		this.knowledgeSearchVersion += 1;
		this.workbenchToken += 1;
		this.workbenchStatusEl = null;
		this.persistenceBannerEl = null;
		this.workbenchErrorEl = null;
		this.proposalListEl = null;
		this.auditListEl = null;
		this.runLogEl = null;
		this.pageMap = {};
		this.activePage = 'agent-dashboard-overview';
		return Promise.resolve();
	}

	scheduleRefresh(): void {
		if (this.isClosed) {
			return;
		}

		this.clearRefreshTimer();
		const viewWindow = this.containerEl.ownerDocument.defaultView;
		if (!viewWindow) {
			return;
		}

		this.refreshTimer = viewWindow.setTimeout(() => {
			this.refreshTimer = null;
			void this.refresh();
		}, 500);
	}

	async refresh(forceFeeds = false): Promise<boolean> {
		if (this.isClosed) {
			return false;
		}
		if (this.refreshPromise) {
			return this.refreshPromise;
		}

		const token = this.lifecycleToken;
		this.setSyncState('正在同步', new Date().toISOString());
		this.refreshPromise = this.dashboard
			.load(forceFeeds)
			.then((result) => {
				if (this.isClosed || token !== this.lifecycleToken) {
					return false;
				}
				this.data = result.dashboard;
				this.render();
				return true;
			})
			.catch((error: unknown) => {
				if (this.isClosed || token !== this.lifecycleToken) {
					return false;
				}
				if (this.data) {
					this.setSyncState('同步失败', this.data.lastSync);
					this.setFeedback(`刷新失败：${this.getErrorMessage(error)}`);
				} else {
					this.renderErrorState(this.getErrorMessage(error));
				}
				showActionError(error);
				return false;
			})
			.finally(() => {
				this.refreshPromise = null;
			});

		return this.refreshPromise;
	}

	private render(): void {
		this.contentEl.empty();
		this.contentEl.addClass('agent-dashboard-view');
		/* DOM 即将重建：旧的 Cytoscape 实例挂在将清除的容器上，必须释放；
			* 星图页是懒加载的，下次切到该页时会用新的 canvasHost 重新创建。 */
		this.graphController?.dispose();
		this.graphController = null;
		this.graphPreviewController?.dispose();
		this.graphPreviewController = null;
		this.graphCanvasHost = null;
		this.graphSearchInput = null;
		this.taskListEl = null;
		this.feedListEl = null;
		this.taskFilterEmptyEl = null;
		this.feedFilterEmptyEl = null;
		this.workbenchStatusEl = null;
		this.persistenceBannerEl = null;
		this.workbenchErrorEl = null;
		this.proposalListEl = null;
		this.auditListEl = null;

		const data = this.data;
		if (!data) {
			this.renderLoadingState();
			return;
		}

		const shell = this.contentEl.createDiv({ cls: 'agent-dashboard-shell' });
		this.renderSidebar(shell, data);

		const workspace = shell.createDiv({ cls: 'agent-dashboard-workspace' });
		this.renderHeader(workspace, data);

		const content = workspace.createDiv({ cls: 'agent-dashboard-content' });
		this.pageMap = {};

/* ===== 总览页 ===== */
			const overviewPage = content.createDiv({ cls: 'agent-dashboard-page' });
			this.pageMap['agent-dashboard-overview'] = overviewPage;
this.renderWelcome(overviewPage, data);
				this.renderActions(overviewPage);
				this.renderStats(overviewPage, data);
				this.renderOverviewGrid(overviewPage, data);
				this.renderHealthPanel(overviewPage);
				this.renderHeatmap(overviewPage, data);

		/* ===== 知识库页 ===== */
		const knowledgePage = content.createDiv({ cls: 'agent-dashboard-page' });
		this.pageMap['agent-dashboard-knowledge'] = knowledgePage;
		this.renderKnowledgeSearch(knowledgePage);

		/* ===== Wiki 层页 ===== */
		const wikiPage = content.createDiv({ cls: 'agent-dashboard-page' });
		this.pageMap['agent-dashboard-wiki'] = wikiPage;
		this.renderWikiLayer(wikiPage);

		/* ===== 素材层页 ===== */
		const materialsPage = content.createDiv({ cls: 'agent-dashboard-page' });
		this.pageMap['agent-dashboard-materials'] = materialsPage;
		this.renderMaterialsLayer(materialsPage);

		/* ===== 任务与计划页 ===== */
		const workbenchPage = content.createDiv({ cls: 'agent-dashboard-page' });
		this.pageMap['agent-dashboard-workbench'] = workbenchPage;
		this.renderWorkbench(workbenchPage);
		this.renderTasks(workbenchPage, data);

/* ===== 项目追踪页（GitHub） ===== */
			const projectsPage = content.createDiv({ cls: 'agent-dashboard-page' });
			this.pageMap['agent-dashboard-agents'] = projectsPage;
			this.renderProjectTracker(projectsPage);

			/* ===== 研究页 ===== */
			const researchPage = content.createDiv({ cls: 'agent-dashboard-page' });
			this.pageMap['agent-dashboard-research'] = researchPage;
			this.renderResearchPage(researchPage);

			/* ===== 内容中心页 ===== */
			const contentPage = content.createDiv({ cls: 'agent-dashboard-page' });
			this.pageMap['agent-dashboard-content'] = contentPage;
			this.renderContentCenter(contentPage);

			/* ===== 知识星图页 ===== */
			const graphPage = content.createDiv({ cls: 'agent-dashboard-page' });
			this.pageMap['agent-dashboard-graph'] = graphPage;
				this.renderGraphPageShell(graphPage);

			/* ===== 每日热点页 ===== */
			const hotPage = content.createDiv({ cls: 'agent-dashboard-page' });
			this.pageMap['agent-dashboard-hot'] = hotPage;
			this.renderHotPage(hotPage);

			/* ===== 对话页（占位） ===== */
			const chatPage = content.createDiv({ cls: 'agent-dashboard-page' });
			this.pageMap['agent-dashboard-chat'] = chatPage;
			this.renderChatPage(chatPage);

		this.showPage(this.activePage);
	}

	private renderKnowledgeSearch(parent: HTMLElement): void {
		const card = parent.createEl('section', { cls: 'agent-dashboard-surface agent-dashboard-knowledge-card', attr: { id: 'agent-dashboard-knowledge', 'aria-labelledby': 'agent-dashboard-knowledge-title' } });
		const header = card.createDiv({ cls: 'agent-dashboard-surface-header compact' });
		const heading = header.createDiv();
		heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: '只读关键词检索' });
		heading.createEl('h2', { attr: { id: 'agent-dashboard-knowledge-title' }, text: '知识库搜索' });
		this.knowledgeStatusEl = heading.createEl('p', { text: this.lifecycleStatusText() });
		const rebuild = header.createEl('button', { cls: 'agent-dashboard-subtle-button', attr: { type: 'button' } });
		rebuild.createSpan({ text: '重建索引' });
		this.registerDomEvent(rebuild, 'click', () => { rebuild.disabled = true; void this.lifecycle.rebuild(createRequestContext('user')).then(() => { this.knowledgeStatusEl?.setText(this.lifecycleStatusText()); }).catch((error: unknown) => { this.knowledgeStatusEl?.setText(`重建失败：${this.getErrorMessage(error)}`); }).finally(() => { rebuild.disabled = false; }); });
		const input = card.createEl('input', { cls: 'agent-dashboard-knowledge-input', attr: { type: 'search', placeholder: '搜索笔记标题、路径、标签或正文', 'aria-label': '搜索知识库' } });
		input.value = this.knowledgeQuery;
		this.registerDomEvent(input, 'input', () => { this.knowledgeQuery = input.value; void this.loadKnowledgeResults(); });
		this.knowledgeResultsEl = card.createDiv({ cls: 'agent-dashboard-knowledge-results' });
		if (this.knowledgeQuery.trim()) void this.loadKnowledgeResults(); else this.renderKnowledgeEmpty('输入关键词开始搜索。');
	}

	private async loadKnowledgeResults(): Promise<void> {
		const resultsEl = this.knowledgeResultsEl;
		if (!resultsEl || this.isClosed) return;
		const query = this.knowledgeQuery.trim();
		const version = ++this.knowledgeSearchVersion;
		if (!query) { this.renderKnowledgeEmpty('输入关键词开始搜索。'); return; }
		this.renderKnowledgeEmpty('正在搜索…');
		try {
				const results = await this.searchService.query({ query, limit: 10, mode: 'hybrid', context: createRequestContext('user') });
			if (this.isClosed || version !== this.knowledgeSearchVersion || resultsEl !== this.knowledgeResultsEl) return;
			resultsEl.empty();
			if (results.length === 0) { this.renderKnowledgeEmpty('没有匹配的笔记。'); return; }
			results.forEach((result) => this.renderKnowledgeResult(result));
		} catch (error) {
			if (!this.isClosed && version === this.knowledgeSearchVersion && resultsEl === this.knowledgeResultsEl) this.renderKnowledgeEmpty(`搜索失败：${this.getErrorMessage(error)}`);
		}
	}

	private renderKnowledgeResult(result: SearchResult): void {
		if (!this.knowledgeResultsEl) return;
		const row = this.knowledgeResultsEl.createEl('button', { cls: 'agent-dashboard-knowledge-result', attr: { type: 'button', 'aria-label': `打开 ${result.title}` } });
		const copy = row.createDiv({ cls: 'agent-dashboard-knowledge-copy' });
		copy.createEl('strong', { text: result.title });
		copy.createSpan({ cls: 'agent-dashboard-knowledge-path', text: result.path });
		copy.createSpan({ cls: 'agent-dashboard-knowledge-snippet', text: result.snippet?.trim() || '（无匹配片段）' });
		const rawHash = typeof result.metadata?.raw_hash === 'string' ? result.metadata.raw_hash : undefined;
		const sourceLabels: Record<string, string> = { keyword: '关键词', semantic: '语义', hybrid: '混合' };
		const sourceLabel = sourceLabels[result.source] ?? result.source;
		copy.createSpan({ cls: 'agent-dashboard-knowledge-meta', text: `${sourceLabel} · ${result.matched_fields.join(', ')}${rawHash ? ` · ${rawHash.slice(0, 8)}` : ''}` });
		this.registerDomEvent(row, 'click', () => { void this.openKnowledgeResult(result); });
	}

	private renderKnowledgeEmpty(message: string): void { this.knowledgeResultsEl?.empty(); this.knowledgeResultsEl?.createDiv({ cls: 'agent-dashboard-empty-state', text: message }); }

	private renderWorkbench(parent: HTMLElement): void {
		const workbenchState = {
			workbenchStatusEl: this.workbenchStatusEl,
			persistenceBannerEl: this.persistenceBannerEl,
			workbenchErrorEl: this.workbenchErrorEl,
			proposalListEl: this.proposalListEl,
			auditListEl: this.auditListEl,
			workbenchToken: this.workbenchToken,
			organizeBusy: this.organizeBusy,
		};
		renderWorkbench(this.buildWorkbenchHost(workbenchState), parent);
		this.workbenchStatusEl = workbenchState.workbenchStatusEl;
		this.persistenceBannerEl = workbenchState.persistenceBannerEl;
		this.workbenchErrorEl = workbenchState.workbenchErrorEl;
		this.proposalListEl = workbenchState.proposalListEl;
		this.auditListEl = workbenchState.auditListEl;
		this.workbenchToken = workbenchState.workbenchToken;
		this.organizeBusy = workbenchState.organizeBusy;
	}

	private buildWorkbenchHost(workbenchState: {
		workbenchStatusEl: HTMLElement | null;
		persistenceBannerEl: HTMLElement | null;
		workbenchErrorEl: HTMLElement | null;
		proposalListEl: HTMLElement | null;
		auditListEl: HTMLElement | null;
		workbenchToken: number;
		organizeBusy: boolean;
	}): WorkbenchPageHost {
		return {
			proposals: this.proposals,
			approvals: this.approvals,
			applyService: this.applyService,
			organize: this.organize,
			audit: this.audit,
			persistence: this.persistence,
			get workbenchStatusEl() { return workbenchState.workbenchStatusEl; },
			set workbenchStatusEl(value) { workbenchState.workbenchStatusEl = value; },
			get persistenceBannerEl() { return workbenchState.persistenceBannerEl; },
			set persistenceBannerEl(value) { workbenchState.persistenceBannerEl = value; },
			get workbenchErrorEl() { return workbenchState.workbenchErrorEl; },
			set workbenchErrorEl(value) { workbenchState.workbenchErrorEl = value; },
			get proposalListEl() { return workbenchState.proposalListEl; },
			set proposalListEl(value) { workbenchState.proposalListEl = value; },
			get auditListEl() { return workbenchState.auditListEl; },
			set auditListEl(value) { workbenchState.auditListEl = value; },
			get workbenchToken() { return workbenchState.workbenchToken; },
			set workbenchToken(value) { workbenchState.workbenchToken = value; },
			get organizeBusy() { return workbenchState.organizeBusy; },
			set organizeBusy(value) { workbenchState.organizeBusy = value; },
			isClosed: () => this.isClosed,
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			getErrorMessage: (error) => this.getErrorMessage(error),
			lifecycleStatusText: () => this.lifecycleStatusText(),
			formatDateTime: (value) => this.formatDateTime(value),
			openSettings: () => {
				const setting = (this.app as unknown as { setting?: { open?: () => void } }).setting;
				setting?.open?.();
			},
		};
	}
	private formatDateTime(value: string): string {
		const date = new Date(value);
		if (Number.isNaN(date.getTime())) {
			return '--';
		}
		return date.toLocaleString('zh-CN', { hour12: false });
	}

	private lifecycleStatusText(): string {
		const state = this.lifecycle.getState();
		return state.status === 'rebuilding' ? `正在重建索引（${state.count} 篇）` : state.status === 'failed' ? `索引失败：${state.error ?? '未知错误'}` : `索引就绪 · ${state.count} 篇`;
	}

	private async openKnowledgeResult(result: SearchResult): Promise<void> {
		const openPath = typeof result.metadata?.open_path === 'string' ? result.metadata.open_path : result.path;
		const file = this.app.vault.getAbstractFileByPath(openPath);
		if (!(file instanceof TFile)) { this.setFeedback(`找不到笔记：${result.path}`); return; }
		await this.app.workspace.getLeaf('tab').openFile(file);
	}

	private renderLoadingState(): void {
		const state = this.contentEl.createDiv({ cls: 'agent-dashboard-loading-state' });
		state.createEl('strong', { text: '正在加载仪表盘' });
		state.createSpan({ text: '正在读取 Vault 和缓存的信息流。' });
	}

	private renderErrorState(message: string): void {
		this.contentEl.empty();
		this.contentEl.addClass('agent-dashboard-view');
		const state = this.contentEl.createDiv({ cls: 'agent-dashboard-loading-state agent-dashboard-error-state' });
		state.createEl('strong', { text: '仪表盘暂时无法加载' });
		state.createSpan({ text: message });
	}

	private renderOverviewGrid(parent: HTMLElement, data: DashboardData): void {
		const graphData = this.lifecycle.getGraphData();
		const nodeCount = graphData.stats.nodeCount || data.vaultHealth.noteCount;
		const edgeCount = graphData.stats.edgeCount;

		const grid = parent.createDiv({ cls: 'agent-dashboard-overview-grid' });

		/* ===== 左栏 ===== */
		const leftStack = grid.createDiv({ cls: 'agent-dashboard-overview-stack' });

		/* 知识星图预览 */
		const graphCard = leftStack.createEl('section', { cls: 'agent-dashboard-surface agent-dashboard-graph-preview' });
		const graphHeader = graphCard.createDiv({ cls: 'agent-dashboard-surface-header' });
		const graphHeading = graphHeader.createDiv();
		graphHeading.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'KNOWLEDGE GRAPH' });
graphHeading.createEl('h2', { text: '知识星图预览' });
			graphHeading.createEl('p', { text: `${nodeCount} 个节点 · ${edgeCount} 个链接` });
		const graphCta = graphHeader.createEl('button', { cls: 'agent-dashboard-graph-preview__cta', attr: { type: 'button', 'aria-label': '进入知识星图' } });
		graphCta.createSpan({ text: '进入星图' });
		graphCta.createSpan({ text: ' ↗' });
		this.registerDomEvent(graphCta, 'click', () => {
			this.activePage = 'agent-dashboard-graph';
			this.showPage('agent-dashboard-graph');
			this.activeViewLabelEl?.setText('知识星图');
		});


		/* 预览缩略图：独立小型 Cytoscape 实例（交互关闭，纯静态），像 Obsidian 主页图谱预览那样展示真实网络。 */
		const previewHost = graphCard.createDiv({ cls: 'agent-dashboard-graph-preview__canvas' });
		this.renderGraphPreview(previewHost);
		/* 最近更新（真实数据：按修改时间取最近 3 篇） */
		const recentCard = leftStack.createEl('section', { cls: 'agent-dashboard-surface' });
		const recentHeader = recentCard.createDiv({ cls: 'agent-dashboard-surface-header' });
		recentHeader.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'RECENT' });
		recentHeader.createEl('h2', { text: '最近更新' });
		const recentList = recentCard.createDiv({ cls: 'agent-dashboard-recent-list' });
		const recentFiles = this.app.vault.getMarkdownFiles()
			.sort((a, b) => b.stat.mtime - a.stat.mtime)
			.slice(0, 3);
		if (recentFiles.length === 0) {
			recentList.createDiv({ cls: 'agent-dashboard-empty-state', text: '暂无笔记。' });
		} else {
			recentFiles.forEach((file) => {
				/* P0-5: 最近项是真实笔记——改为按钮并接上「点击打开笔记」 */
				const row = recentList.createEl('button', {
					cls: 'agent-dashboard-recent-item',
					attr: { type: 'button', 'aria-label': `打开笔记 ${file.basename}` },
				});
				row.createSpan({ cls: 'agent-dashboard-status-dot agent-dashboard-recent-dot', attr: { 'aria-hidden': 'true' } });
				row.createSpan({ cls: 'agent-dashboard-recent-item__title', text: file.basename });
				row.createSpan({ cls: 'agent-dashboard-recent-item__meta', text: file.parent?.path ?? '/' });
				row.createSpan({ cls: 'agent-dashboard-recent-item__meta', text: this.formatDate(new Date(file.stat.mtime)) });
				this.registerDomEvent(row, 'click', () => { void this.openNote(file.path); });
			});
		}

		/* ===== 右栏 ===== */
		const rightStack = grid.createDiv({ cls: 'agent-dashboard-overview-stack' });

		/* 生产动态（暂无真实数据源，诚实空态） */
		const pipelineCard = rightStack.createEl('section', { cls: 'agent-dashboard-surface' });
		const pipelineHeader = pipelineCard.createDiv({ cls: 'agent-dashboard-surface-header' });
		const pipelineHeading = pipelineHeader.createDiv();
		pipelineHeading.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'PIPELINE' });
		pipelineHeading.createEl('h2', { text: '生产动态' });
		const pipelineBody = pipelineCard.createDiv({ cls: 'agent-dashboard-pipeline' });
		pipelineBody.createDiv({ cls: 'agent-dashboard-empty-state', text: '暂无生产动态。' });

		/* 知识层健康度（真实数据：来自知识图谱统计） */
		const wikiCard = rightStack.createEl('section', { cls: 'agent-dashboard-surface' });
		const wikiHeader = wikiCard.createDiv({ cls: 'agent-dashboard-surface-header' });
		wikiHeader.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'WIKI STATUS' });
		wikiHeader.createEl('h2', { text: '知识层健康度' });
		const wikiBody = wikiCard.createDiv({ cls: 'agent-dashboard-pipeline' });
		[
			{ label: '图谱节点', count: graphData.stats.nodeCount, color: 'var(--color-green)' },
			{ label: '双向链接', count: graphData.stats.edgeCount, color: 'var(--color-orange)' },
			{ label: '孤立节点', count: graphData.stats.isolatedCount, color: 'var(--text-faint)' },
		].forEach((item) => {
			const row = wikiBody.createDiv({ cls: 'agent-dashboard-pipeline__row' });
			const dot = row.createSpan({
					cls: 'agent-dashboard-status-dot agent-dashboard-pipeline-dot',
					attr: { 'aria-hidden': 'true' },
				});
				dot.setCssProps({ '--pipeline-dot-color': item.color, '--pipeline-dot-shadow': 'var(--background-modifier-hover)' });
			row.createSpan({ cls: 'agent-dashboard-pipeline__title', text: item.label });
			row.createSpan({ cls: 'agent-dashboard-pipeline__stage mono', text: String(item.count) });
		});
	}

	private renderHealthPanel(parent: HTMLElement): void {
		const card = parent.createEl('section', { cls: 'agent-dashboard-surface' });
		const header = card.createDiv({ cls: 'agent-dashboard-surface-header' });
		const heading = header.createDiv();
		heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'SYSTEM HEALTH' });
		heading.createEl('h2', { text: '系统健康' });
		const patrolBtn = header.createEl('button', { cls: 'agent-dashboard-subtle-button', attr: { type: 'button' } });
		patrolBtn.createSpan({ text: '运行巡检' });

		const statusEl = card.createDiv({ cls: 'agent-dashboard-health-list' });
		const lifecycleState = this.lifecycle.getState();
		const items = [
			{ label: '索引状态', value: lifecycleState.status === 'ready' ? `就绪 · ${lifecycleState.count} 篇` : lifecycleState.status === 'rebuilding' ? '重建中' : '失败', ok: lifecycleState.status === 'ready' },
			{ label: '持久化', value: this.persistence.degraded ? '降级' : this.persistence.restored ? '就绪' : '未恢复', ok: !this.persistence.degraded && this.persistence.restored },
			{ label: '项目追踪', value: this.projectTracker.getRepos().length > 0 ? this.projectTracker.getRepos().join(', ') : '未配置', ok: this.projectTracker.getRepos().length > 0 },
		];
		items.forEach((item) => {
			const row = statusEl.createDiv({ cls: 'agent-dashboard-health-row' });
			row.createSpan({ cls: 'agent-dashboard-status-dot agent-dashboard-health-dot', attr: { style: `background:${item.ok ? 'var(--color-green)' : 'var(--color-orange)'};box-shadow:0 0 0 3px var(--background-modifier-hover);` } });
			row.createSpan({ cls: 'agent-dashboard-health-label', text: item.label });
			row.createSpan({ cls: 'agent-dashboard-health-value', text: item.value });
		});

		this.registerDomEvent(patrolBtn, 'click', async () => {
			patrolBtn.disabled = true;
			patrolBtn.setText('巡检中…');
			try {
				const report = await this.patrolService.patrol();
				new Notice(`巡检完成：${report.noteCount} 篇笔记，${report.missingFrontmatter} 篇缺 frontmatter`);
				statusEl.empty();
				const rows = [
					{ label: '笔记总数', value: String(report.noteCount), ok: report.noteCount > 0 },
					{ label: '缺 frontmatter', value: String(report.missingFrontmatter), ok: report.missingFrontmatter === 0 },
					{ label: '巡检时间', value: new Date(report.timestamp).toLocaleTimeString('zh-CN', { hour12: false }), ok: true },
				];
				rows.forEach((row) => {
					const r = statusEl.createDiv({ cls: 'agent-dashboard-health-row' });
					r.createSpan({ cls: 'agent-dashboard-status-dot agent-dashboard-health-dot', attr: { style: `background:${row.ok ? 'var(--color-green)' : 'var(--color-orange)'};box-shadow:0 0 0 3px var(--background-modifier-hover);` } });
					r.createSpan({ cls: 'agent-dashboard-health-label', text: row.label });
					r.createSpan({ cls: 'agent-dashboard-health-value', text: row.value });
				});
			} finally {
				patrolBtn.disabled = false;
				patrolBtn.setText('运行巡检');
			}
		});
	}

	private renderGraphPageShell(parent: HTMLElement): void {
		const data = this.getGraphDataCached();
		const nodeCount = data.stats.nodeCount;

		const shell = parent.createDiv({ cls: 'agent-dashboard-graph-page-shell' });

		/* ===== 顶部信息区 ===== */
		const header = shell.createDiv({ cls: 'agent-dashboard-graph-header' });
		const headerText = header.createDiv({ cls: 'agent-dashboard-graph-header__text' });
		headerText.createSpan({ cls: 'agent-dashboard-graph-header__code', text: '// KNOWLEDGE GRAPH' });
		headerText.createEl('h1', { text: '知识星图' });
		headerText.createEl('p', { text: '像在 Obsidian 里一样探索真实双链：悬停看关系，点击聚焦邻居，双击进入文档。' });
		header.createSpan({ text: `LIVE VAULT · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, cls: 'agent-dashboard-graph-header__badge' });

		/* ===== 顶部通栏搜索框 ===== */
		const topSearch = shell.createDiv({ cls: 'agent-dashboard-graph-topsearch' });
		topSearch.createSpan({ cls: 'agent-dashboard-graph-topsearch__icon', text: '🔍' });
		const searchInput = topSearch.createEl('input', { attr: { type: 'search', placeholder: `搜索 ${nodeCount} 个知识页…`, 'aria-label': '搜索图谱节点' } });
		this.graphSearchInput = searchInput;

		/* ===== 主体：左侧筛选栏 + 右侧画布 ===== */
		const body = shell.createDiv({ cls: 'agent-dashboard-graph-body' });

		/* ---- 左侧 GRAPH LENS 筛选栏 ---- */
		const lens = body.createDiv({ cls: 'agent-dashboard-graph-lens' });
		lens.createSpan({ cls: 'agent-dashboard-graph-lens__code', text: 'GRAPH LENS' });
		lens.createEl('h3', { text: '图谱透镜' });

		const lensSummary = lens.createDiv({ cls: 'agent-dashboard-graph-lens__summary', text: `SHOWING ${nodeCount} / ${nodeCount}` });

		/* 页面类型分组 */
		lens.createSpan({ cls: 'agent-dashboard-graph-lens__group-label', text: 'PAGE TYPE' });
		const typeCounts: Record<string, number> = { wiki: 0, raw: 0, inbox: 0, note: 0, stub: 0 };
		data.nodes.forEach((n) => { typeCounts[n.type] = (typeCounts[n.type] ?? 0) + 1; });
		const typeColors: Record<string, string> = { wiki: '#7BA688', raw: '#D4A574', inbox: '#B7824E', note: '#888580', stub: '#C9C3BA' };
		const typeLabels: Record<string, string> = { wiki: '概念', raw: '素材', inbox: '收件箱', note: '笔记', stub: '悬空链接' };

		let activeLens: string | null = null;
		const lensItems: HTMLButtonElement[] = [];
		const setLens = (type: string | null): void => {
			activeLens = activeLens === type ? null : type;
			lensItems.forEach((item) => {
				const isActive = item.dataset.lensType === activeLens;
				item.classList.toggle('is-active', isActive);
				item.setAttr('aria-pressed', String(isActive));
			});
			this.graphController?.filterByType(activeLens);
		};

		Object.entries(typeCounts).forEach(([type, count]) => {
			if (count === 0) return;
			const item = lens.createEl('button', {
				cls: 'agent-dashboard-graph-lens__item',
				attr: { type: 'button', 'data-lens-type': type, 'aria-pressed': 'false' },
			});
			item.createSpan({ cls: 'agent-dashboard-graph-lens__dot', attr: { style: `background:${typeColors[type] ?? 'var(--text-muted)'};` } });
			item.createSpan({ cls: 'agent-dashboard-graph-lens__label', text: typeLabels[type] ?? type });
			item.createSpan({ cls: 'agent-dashboard-graph-lens__count', text: String(count) });
			lensItems.push(item);
			this.registerDomEvent(item, 'click', () => setLens(type));
		});

		/* 知识状态分组（按是否有连接区分） */
		lens.createSpan({ cls: 'agent-dashboard-graph-lens__group-label', text: 'KNOWLEDGE STATUS' });
		const connectedCount = data.stats.nodeCount - data.stats.isolatedCount;
		const activeItem = lens.createEl('button', {
			cls: 'agent-dashboard-graph-lens__item',
			attr: { type: 'button', 'data-lens-type': 'connected', 'aria-pressed': 'false' },
		});
		activeItem.createSpan({ cls: 'agent-dashboard-graph-lens__dot', attr: { style: 'background:#7BA688;' } });
		activeItem.createSpan({ cls: 'agent-dashboard-graph-lens__label', text: '活跃' });
		activeItem.createSpan({ cls: 'agent-dashboard-graph-lens__count', text: String(connectedCount) });
		lensItems.push(activeItem);
		this.registerDomEvent(activeItem, 'click', () => setLens('connected'));

		const isolatedItem = lens.createEl('button', {
			cls: 'agent-dashboard-graph-lens__item',
			attr: { type: 'button', 'data-lens-type': 'isolated', 'aria-pressed': 'false' },
		});
		isolatedItem.createSpan({ cls: 'agent-dashboard-graph-lens__dot', attr: { style: 'background:#C9C3BA;' } });
		isolatedItem.createSpan({ cls: 'agent-dashboard-graph-lens__label', text: '孤立' });
		isolatedItem.createSpan({ cls: 'agent-dashboard-graph-lens__count', text: String(data.stats.isolatedCount) });
		lensItems.push(isolatedItem);
		this.registerDomEvent(isolatedItem, 'click', () => setLens('isolated'));

		/* 小注 */
		lens.createDiv({ cls: 'agent-dashboard-graph-lens__note', text: '节点大小代表连接数' });

		/* ---- 右侧画布区 ---- */
		const canvasArea = body.createDiv({ cls: 'agent-dashboard-graph-canvasarea' });

		const emptyHint = canvasArea.createDiv({ cls: 'agent-dashboard-graph-empty', text: '暂无图谱数据：创建带 [[双向链接]] 的笔记后，这里会展示笔记间的关联网络。' });
		emptyHint.hidden = data.nodes.length > 0;

		/* 图谱画布容器（Cytoscape 挂载点，懒创建） */
		const canvasHost = canvasArea.createDiv({ cls: 'agent-dashboard-graph-canvas-host' });
		canvasHost.id = 'agent-dashboard-graph-canvas';
		this.graphCanvasHost = canvasHost;

		/* 画布内右下角缩放控件 */
		const zoomBar = canvasArea.createDiv({ cls: 'agent-dashboard-graph-zoom' });
		const zoomOut = zoomBar.createEl('button', { cls: 'agent-dashboard-graph-zoom__btn', attr: { type: 'button', 'aria-label': '缩小' } });
		zoomOut.setText('−');
		const zoomLabel = zoomBar.createSpan({ cls: 'agent-dashboard-graph-zoom__label', text: '100%' });
		const zoomIn = zoomBar.createEl('button', { cls: 'agent-dashboard-graph-zoom__btn', attr: { type: 'button', 'aria-label': '放大' } });
		zoomIn.setText('+');
		this.registerDomEvent(zoomOut, 'click', () => this.graphController?.zoomBy(-0.1));
		this.registerDomEvent(zoomIn, 'click', () => this.graphController?.zoomBy(0.1));
		this.graphZoomLabel = zoomLabel;

		/* ---- 底部提示条 + 统计（画布区底部居中） ---- */
		const footer = canvasArea.createDiv({ cls: 'agent-dashboard-graph-footer' });
		footer.createDiv({ cls: 'agent-dashboard-graph-hint', text: '选择一个节点，展开它的局部知识网络' });
		const stats = footer.createDiv({ cls: 'agent-dashboard-graph-stats' });
		const statsNodes = stats.createSpan();
		statsNodes.createEl('b', { text: String(nodeCount) });
		statsNodes.append(' 页面');
		const statsEdges = stats.createSpan();
		statsEdges.createEl('b', { text: String(data.stats.edgeCount) });
		statsEdges.append(' 双链');
		const statsStubs = stats.createSpan();
		statsStubs.createEl('b', { text: String(data.stats.stubCount) });
		statsStubs.append(' 悬空');
		const statsIsolated = stats.createSpan();
		statsIsolated.createEl('b', { text: String(data.stats.isolatedCount) });
		statsIsolated.append(' 孤岛');

		/* 统计/缩放联动更新 */
		const updateStats = (c: { nodeCount: number; edgeCount: number; stubCount: number }): void => {
			statsNodes.firstChild?.remove();
			statsNodes.createEl('b', { text: String(c.nodeCount) });
			statsEdges.firstChild?.remove();
			statsEdges.createEl('b', { text: String(c.edgeCount) });
			statsStubs.firstChild?.remove();
			statsStubs.createEl('b', { text: String(c.stubCount) });
			lensSummary.setText(`SHOWING ${c.nodeCount} / ${data.stats.nodeCount + data.stats.stubCount}`);
			emptyHint.hidden = c.nodeCount > 0;
		};

		this.registerDomEvent(searchInput, 'input', () => {
			this.graphController?.search(searchInput.value);
		});

		/* 记住统计刷新回调，供 ensureGraph 在数据变化时更新 */
		this.graphStatsUpdater = updateStats;
	}



	/** 图数据按索引版本缓存：索引没变就不重算（本地索引 → GraphData 适配）。 */
	private getGraphDataCached(): import('../application/graphTypes').GraphData {
		const state = this.lifecycle.getState();
		const version = state.status === 'ready' ? state.count : -1;
		if (this.graphDataCache && this.graphDataCache.version === version) {
			return this.graphDataCache.data;
		}
		const raw = this.lifecycle.getGraphData();
		const data: import('../application/graphTypes').GraphData = {
			nodes: raw.nodes.map((n) => ({ id: n.id, title: n.title, type: n.type as import('../application/graphTypes').GraphNodeType, degree: n.degree })),
			edges: raw.edges.map((e) => ({ source: e.source, target: e.target })),
			stats: { nodeCount: raw.stats.nodeCount, edgeCount: raw.stats.edgeCount, isolatedCount: raw.stats.isolatedCount, stubCount: 0 },
		};
		this.graphDataCache = { version, data };
		return data;
	}

	private ensureGraph(): void {
		if (this.graphController || !this.graphCanvasHost) return;
		const graphData = this.getGraphDataCached();

		this.graphController = createKnowledgeGraph(this.graphCanvasHost, {
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			openPath: async (path) => {
				if (!path) return;
				const file = this.app.vault.getAbstractFileByPath(path);
				if (file instanceof TFile) {
					await this.app.workspace.getLeaf('tab').openFile(file);
				} else {
					this.setFeedback(`找不到笔记：${path}`);
				}
			},
			setFeedback: (message) => this.setFeedback(message),
			onRefresh: () => {
				/* 刷新由主流程 setData 驱动 */
			},
			onNodeCountChange: (c) => {
				this.graphStatsUpdater?.(c);
			},
			onZoomChange: (percent) => {
				if (this.graphZoomLabel) {
					this.graphZoomLabel.setText(`${percent}%`);
				}
			},
		});
		this.graphController.setData(graphData);
	}


	private renderGraphPreview(host: HTMLElement): void {
		const data = this.getGraphDataCached();
		if (data.nodes.length === 0) return;
		/* 缩略图不随每次刷新重建；render 开头已 dispose，这里直接建新的。 */
		this.graphPreviewController?.dispose();
		this.graphPreviewController = createKnowledgeGraph(host, {
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			openPath: async () => { /* 预览不响应点击 */ },
			setFeedback: () => { /* 预览无反馈 */ },
			onRefresh: () => { /* 预览不刷新 */ },
			onNodeCountChange: () => { /* 预览不更新统计 */ },
		}, { preview: true });
		this.graphPreviewController.setData(data);
		this.graphPreviewController.fit();
	}



	private renderHotPage(parent: HTMLElement): void {
		const section = parent.createEl('section');
		const header = section.createDiv({ cls: 'agent-dashboard-actions-heading' });
		const heading = header.createDiv();
		heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: '🔥 DAILY HOT', attr: { style: 'color:var(--color-orange);' } });
		heading.createEl('h2', { text: '每日热点', attr: { style: 'font-size:20px;font-weight:700;' } });
		heading.createEl('p', { text: '聚合公开热点，打开页面自动加载实时数据；数据源不可用时显示示例数据。', attr: { style: 'font-size:13px;color:var(--text-muted);margin-top:4px;' } });
		const refreshBtn = header.createEl('button', { cls: 'agent-dashboard-subtle-button', attr: { type: 'button' } });
		refreshBtn.createSpan({ text: '刷新热点' });

		const grid = section.createDiv({ cls: 'agent-dashboard-hot-grid' });
		grid.createDiv({ cls: 'agent-dashboard-empty-state', text: '正在加载热点…' });

		/* 示例数据（数据源不可用时的兜底，避免空白页） */
		const mockData: HotItem[] = [
			{ rank: 1, title: '示例热点 1：AI 大模型技术新进展（示例数据，刷新后加载真实热点）', desc: '这是示例数据，仅在无法连接热点数据源时显示。', category: 'AI', source: '示例', heat: '—', detail: '点击「刷新热点」加载知乎实时热点；若网络不可用则保留示例。' },
			{ rank: 2, title: '示例热点 2：科技行业动态速览（示例数据）', desc: '这是示例数据，仅在无法连接热点数据源时显示。', category: '科技', source: '示例', heat: '—', detail: '点击「刷新热点」加载知乎实时热点；若网络不可用则保留示例。' },
			{ rank: 3, title: '示例热点 3：开发者工具与开源社区（示例数据）', desc: '这是示例数据，仅在无法连接热点数据源时显示。', category: '开发', source: '示例', heat: '—', detail: '点击「刷新热点」加载知乎实时热点；若网络不可用则保留示例。' },
		];

		/* 先展示示例，随后自动加载真实热点 */
		this.renderHotCards(grid, mockData);
		void this.loadHot(refreshBtn, grid);

		this.registerDomEvent(refreshBtn, 'click', () => {
			void this.loadHot(refreshBtn, grid);
		});
	}

	private async loadHot(refreshBtn: HTMLButtonElement, grid: HTMLElement): Promise<void> {
		if (refreshBtn.disabled) return;
		refreshBtn.disabled = true;
		refreshBtn.setText('加载中…');
		grid.empty();
		grid.createDiv({ cls: 'agent-dashboard-empty-state', text: '正在加载热点…' });
		try {
			const items = await this.fetchHotItems();
			if (items) {
				this.renderHotCards(grid, items);
			} else {
				this.renderHotCards(grid, []);
			}
		} finally {
			refreshBtn.disabled = false;
			refreshBtn.setText('刷新热点');
		}
	}

	private async fetchHotItems(): Promise<HotItem[] | null> {
		/* 多源轮换：先试 vvhan 聚合（返回即用），再试知乎热榜，全部失败返回 null */
		const vvhan = await this.fetchVvhanHot();
		if (vvhan) return vvhan;
		return this.fetchZhihuHot();
	}

	private async fetchVvhanHot(): Promise<HotItem[] | null> {
		try {
			const resp = await requestUrl({
				url: 'https://api.vvhan.com/api/hotlist?type=all',
				method: 'GET',
				headers: { 'User-Agent': 'Mozilla/5.0' },
				timeout: 10000,
			} as Parameters<typeof requestUrl>[0] & { timeout?: number });
			if (resp.status !== 200) return null;
			const payload: unknown = resp.json;
			if (!isRecord(payload) || !Array.isArray(payload.data)) return null;
			const items: HotItem[] = [];
			payload.data.slice(0, 6).forEach((item: unknown, i: number) => {
				if (!isRecord(item) || typeof item.title !== 'string' || !item.title) return;
				const hot = typeof item.hot === 'string' ? item.hot : typeof item.hot === 'number' ? String(item.hot) : '';
				items.push({
					rank: i + 1,
					title: item.title,
					desc: typeof item.desc === 'string' ? item.desc : '',
					category: '热点',
					source: '聚合',
					heat: hot || '—',
					detail: typeof item.url === 'string' ? item.url : '',
				});
			});
			return items.length > 0 ? items : null;
		} catch {
			return null;
		}
	}

	private async fetchZhihuHot(): Promise<HotItem[] | null> {
		try {
			const resp = await requestUrl({
				url: 'https://www.zhihu.com/api/v3/feed/topstory/hot-lists',
				method: 'GET',
				headers: { 'User-Agent': 'Mozilla/5.0' },
				timeout: 10000,
			} as Parameters<typeof requestUrl>[0] & { timeout?: number });
			const hotItems: HotItem[] = [];
			if (resp.status === 200 && isRecord(resp.json) && Array.isArray(resp.json.data)) {
				resp.json.data.slice(0, 6).forEach((item: unknown, i: number) => {
					if (!isRecord(item)) return;
					const target = isRecord(item.target) ? item.target : undefined;
					const feedSpecific = isRecord(item.feedSpecific) ? item.feedSpecific : undefined;
					hotItems.push({
						rank: i + 1,
						title: typeof target?.title === 'string' ? target.title : '热点',
						desc: typeof target?.excerpt === 'string' ? target.excerpt : (isRecord(target?.titleArea) && typeof target.titleArea.text === 'string' ? target.titleArea.text : ''),
						category: typeof feedSpecific?.currentType === 'string' ? feedSpecific.currentType : '热点',
						source: '知乎',
						heat: `${(typeof item.detailText === 'string' ? item.detailText.replace(/[^0-9]/g, '') : '') || '—'} 热度`,
						detail: typeof target?.excerpt === 'string' ? target.excerpt : '点击查看详情',
					});
				});
			}
			return hotItems.length > 0 ? hotItems : null;
		} catch {
			return null;
		}
	}

	private renderHotCards(grid: HTMLElement, items: HotItem[]): void {
		grid.empty();
		if (items.length === 0) {
			grid.createDiv({ cls: 'agent-dashboard-empty-state', text: '热点数据加载失败，请检查网络后点击「刷新热点」重试。' });
			return;
		}
		items.forEach((item) => {
			const card = grid.createDiv({ cls: 'agent-dashboard-hot-card', attr: { role: 'button', tabindex: '0', 'aria-expanded': 'false', 'aria-label': `热点 ${item.rank}：${item.title}` } });
			const rankClass = item.rank <= 3 ? ` agent-dashboard-hot-rank top${item.rank}` : ' agent-dashboard-hot-rank';
			card.createSpan({ cls: rankClass, text: String(item.rank) });
			const content = card.createDiv({ cls: 'agent-dashboard-hot-content' });
			content.createSpan({ cls: 'agent-dashboard-hot-title', text: item.title });
			content.createEl('p', { cls: 'agent-dashboard-hot-desc', text: item.desc });
			const meta = content.createDiv({ cls: 'agent-dashboard-hot-meta' });
			meta.createSpan({ cls: 'agent-dashboard-hot-category', text: item.category });
			meta.createSpan({ cls: 'agent-dashboard-hot-source', text: item.source });
			meta.createSpan({ text: `${item.heat} 热度` });
			/* P1-5/P2-1: 详情折叠改为 grid-rows 0fr→1fr 过渡(class 驱动),卡片补键盘语义 */
			const detailWrap = content.createDiv({ cls: 'agent-dashboard-hot-detail' });
			detailWrap.createDiv({ cls: 'agent-dashboard-hot-detail__inner', text: item.detail });
			const toggleDetail = (): void => {
				const expanded = card.getAttribute('aria-expanded') === 'true';
				card.setAttr('aria-expanded', String(!expanded));
				card.toggleClass('is-expanded', !expanded);
				detailWrap.toggleClass('is-open', !expanded);
			};
			this.registerDomEvent(card, 'click', toggleDetail);
			this.registerDomEvent(card, 'keydown', (event: Event) => {
				const ke = event as KeyboardEvent;
				if (ke.key === 'Enter' || ke.key === ' ') {
					ke.preventDefault();
					toggleDetail();
				}
			});
		});
	}

	private renderResearchPage(parent: HTMLElement): void {
		const section = parent.createEl('section');
		const header = section.createDiv({ cls: 'agent-dashboard-actions-heading' });
		const heading = header.createDiv();
		heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: '🔬 RESEARCH' });
		heading.createEl('h2', { text: '后台研究', attr: { style: 'font-size:20px;font-weight:700;' } });
		heading.createEl('p', { text: '提交研究任务，AI 自动搜索、整理资料并生成报告。', attr: { style: 'font-size:13px;color:var(--text-muted);margin-top:4px;' } });

		/* 输入区 */
		const inputArea = section.createDiv({ cls: 'agent-dashboard-research-input-area' });
		const input = inputArea.createEl('input', {
			cls: 'agent-dashboard-chat-input',
			attr: { type: 'text', placeholder: '输入研究主题…', 'aria-label': '研究主题' },
		});
		const submitBtn = inputArea.createEl('button', {
			cls: 'agent-dashboard-chat-send-btn',
			attr: { type: 'button' },
		});
		submitBtn.createSpan({ text: '开始研究' });

		/* 任务列表 */
		const taskList = section.createDiv({ cls: 'agent-dashboard-research-tasks' });

		this.registerDomEvent(submitBtn, 'click', () => void this.handleResearchSubmit(input, taskList, submitBtn));
		this.registerDomEvent(input, 'keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter') void this.handleResearchSubmit(input, taskList, submitBtn);
		});

		/* 加载已有任务 */
		void this.loadResearchTasks(taskList);
	}

	private async handleResearchSubmit(input: HTMLInputElement, taskList: HTMLElement, btn: HTMLButtonElement): Promise<void> {
		const query = input.value.trim();
		if (!query) return;
		input.value = '';
		btn.disabled = true;
		btn.setText('研究中…');

		try {
			const taskId = await this.researchService.submit(query, createRequestContext('user'));
			/* 轮询任务状态直到终态（上限 60 秒），代替固定等待 */
			const deadline = Date.now() + 60_000;
			while (Date.now() < deadline) {
				const task = await this.researchService.getStatus(taskId, createRequestContext('user'));
				if (!task || task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
			await this.loadResearchTasks(taskList);
		} catch (error) {
			new Notice(`研究失败：${this.getErrorMessage(error)}`);
		} finally {
			btn.disabled = false;
			btn.setText('开始研究');
		}
	}

	private async loadResearchTasks(taskList: HTMLElement): Promise<void> {
		taskList.empty();
		try {
			const tasks = await this.researchService.list(createRequestContext('user'));
			if (tasks.length === 0) {
				taskList.createDiv({ cls: 'agent-dashboard-empty-state', text: '暂无研究任务。输入主题开始研究。' });
				return;
			}
			tasks.slice(0, 10).forEach((task) => {
				const card = taskList.createDiv({ cls: 'agent-dashboard-research-task' });
				const top = card.createDiv({ cls: 'agent-dashboard-research-task-top' });
				top.createSpan({ cls: 'agent-dashboard-research-task-query', text: task.query });
				const statusColors: Record<string, string> = { completed: 'var(--color-green)', running: 'var(--interactive-accent)', failed: 'var(--color-red)', cancelled: 'var(--text-faint)', queued: 'var(--color-orange)' };
				top.createSpan({ cls: 'agent-dashboard-research-task-status', text: task.status === 'completed' ? '已完成' : task.status === 'running' ? '进行中' : task.status === 'failed' ? '失败' : task.status === 'cancelled' ? '已取消' : '排队中', attr: { style: `color:${statusColors[task.status] ?? 'var(--text-muted)'};` } });
				if (task.result?.reportPath) {
					card.createSpan({ cls: 'agent-dashboard-research-task-path', text: `📄 ${task.result.reportPath}` });
				}
				if (task.error) {
					card.createSpan({ cls: 'agent-dashboard-research-task-error', text: `❌ ${task.error}` });
				}
			});
		} catch {
			taskList.createDiv({ cls: 'agent-dashboard-empty-state', text: '加载研究任务失败。' });
		}
	}

	private renderChatPage(parent: HTMLElement): void {
		const chatState = {
			chatService: this.chatService,
			chatMessagesEl: this.chatMessagesEl,
		};
		renderChatPage({
			get chatService() { return chatState.chatService; },
			get chatMessagesEl() { return chatState.chatMessagesEl; },
			set chatMessagesEl(value) { chatState.chatMessagesEl = value; },
			isClosed: () => this.isClosed,
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			getErrorMessage: (error) => this.getErrorMessage(error),
		}, parent);
		this.chatMessagesEl = chatState.chatMessagesEl;
	}

		private showPage(target: string, animate = true): void {
			Object.values(this.pageMap).forEach((page) => {
				page.hidden = true;
				page.removeClass('is-entering');
			});
			const page = this.pageMap[target];
			if (page) {
				page.hidden = false;
				if (animate) {
					/* P0-3: 轻过渡——让出主线程一帧后补入场类;快速切换先清旧 timer */
					const viewWindow = this.containerEl.ownerDocument.defaultView;
					if (viewWindow) {
						if (this.pageEntranceTimer !== null) viewWindow.clearTimeout(this.pageEntranceTimer);
						this.pageEntranceTimer = viewWindow.setTimeout(() => {
							this.pageEntranceTimer = null;
							if (page.isConnected) page.addClass('is-entering');
						}, 10);
					}
				}
			}
			/* 星图页：容器从 hidden 变为可见，需重新测量尺寸并重排布局 */
			if (target === 'agent-dashboard-graph') {
			this.ensureGraph();
			this.graphController?.fit();
			}
		}

	private renderSidebar(parent: HTMLElement, data: DashboardData): void {
		const sidebar = parent.createEl('aside', {
			cls: 'agent-dashboard-sidebar',
			attr: { 'aria-label': '主导航' },
		});
		const brand = sidebar.createDiv({ cls: 'agent-dashboard-brand' });
		brand.createDiv({ cls: 'agent-dashboard-brand-mark', text: 'TT' });
		const brandCopy = brand.createDiv({ cls: 'agent-dashboard-brand-copy' });
		brandCopy.createEl('strong', { text: '智能体工作台' });
		brandCopy.createSpan({ text: '个人工作空间' });

		const nav = sidebar.createEl('nav', {
			cls: 'agent-dashboard-nav',
			attr: { 'aria-label': '工作区导航' },
		});
		nav.createEl('p', { cls: 'agent-dashboard-nav-label', text: '工作区' });
		const navButtons: HTMLButtonElement[] = [];

		NAV_ITEMS.forEach((item, index) => {
			const button = nav.createEl('button', {
				cls: `agent-dashboard-nav-item${index === 0 ? ' is-active' : ''}`,
				attr: {
					type: 'button',
					'aria-pressed': index === 0 ? 'true' : 'false',
				},
			});
			const icon = button.createSpan({
				cls: 'agent-dashboard-nav-icon',
				attr: { 'aria-hidden': 'true' },
			});
			setIcon(icon, item.icon);
			button.createSpan({ text: item.label });
			navButtons.push(button);

this.registerDomEvent(button, 'click', () => {
					navButtons.forEach((navButton) => {
						const isActive = navButton === button;
						navButton.classList.toggle('is-active', isActive);
						navButton.setAttr('aria-pressed', String(isActive));
					});
					this.activeViewLabelEl?.setText(item.label);
					if (item.label === '设置') {
						/* 打开 Obsidian 设置并定位到本插件 */
						const setting = (this.app as unknown as { setting: { open: () => void; openTabById?: (id: string) => void } }).setting;
						setting.open();
						setting.openTabById?.('agent-dashboard');
						this.setFeedback('已打开插件设置。');
						return;
					}
					if (item.target) {
						this.activePage = item.target;
						this.showPage(item.target);
						this.setFeedback(`已跳转到${item.label}。`);
						return;
					}
					this.setFeedback('插件设置请从 Obsidian 设置中打开。');
				});
		});

		const footer = sidebar.createDiv({ cls: 'agent-dashboard-sidebar-footer' });
		footer.createSpan({ cls: 'agent-dashboard-status-dot', attr: { 'aria-hidden': 'true' } });
		const footerCopy = footer.createDiv();
		footerCopy.createSpan({ text: '最后同步' });
		this.sidebarSyncEl = footerCopy.createEl('strong', {
			text: this.formatTime(data.lastSync),
		});
	}

	private renderHeader(parent: HTMLElement, data: DashboardData): void {
		const header = parent.createEl('header', { cls: 'agent-dashboard-toolbar' });
		const title = header.createDiv({ cls: 'agent-dashboard-toolbar-title' });
		title.createEl('strong', { text: '智能体工作台' });
		title.createSpan({ cls: 'agent-dashboard-toolbar-divider', attr: { 'aria-hidden': 'true' } });
		this.activeViewLabelEl = title.createSpan({ text: '总览' });

		const actions = header.createDiv({ cls: 'agent-dashboard-toolbar-actions' });
		const search = actions.createEl('label', { cls: 'agent-dashboard-search' });
		const searchIcon = search.createSpan({ attr: { 'aria-hidden': 'true' } });
		setIcon(searchIcon, 'search');
		const searchInput = search.createEl('input', {
			attr: {
				type: 'search',
				placeholder: '搜索工作区、任务或知识',
				'aria-label': '搜索工作区、任务或知识',
				'aria-controls': 'agent-dashboard-tasks agent-dashboard-agents',
			},
		});
		searchInput.value = this.searchQuery;
		this.registerDomEvent(searchInput, 'input', () => {
			this.searchQuery = searchInput.value;
			this.updateSearchVisibility();
		});
		/* 回车：跳转到知识库页并执行全库搜索 */
		this.registerDomEvent(searchInput, 'keydown', (event: KeyboardEvent) => {
			if (event.key !== 'Enter') return;
			const query = searchInput.value.trim();
			this.searchQuery = query;
			this.knowledgeQuery = query;
			this.activePage = 'agent-dashboard-knowledge';
			this.showPage('agent-dashboard-knowledge', false); /* P0-3: 键盘回车跳页不播入场动画 */
			this.activeViewLabelEl?.setText('知识库');
			if (query) {
				void this.loadKnowledgeResults();
			} else {
				this.renderKnowledgeEmpty('输入关键词开始搜索。');
			}
			this.setFeedback(query ? `正在知识库搜索「${query}」…` : '请输入搜索关键词。');
		});

		const syncState = actions.createDiv({ cls: 'agent-dashboard-sync-state' });
		syncState.createSpan({ cls: 'agent-dashboard-status-dot', attr: { 'aria-hidden': 'true' } });
		this.liveLabelEl = syncState.createSpan({ text: '已同步' });
		syncState.createSpan({ text: '·', attr: { 'aria-hidden': 'true' } });
		this.syncTimeEl = syncState.createSpan({
			text: `最后同步 ${this.formatTime(data.lastSync)}`,
		});

		const refreshButton = actions.createEl('button', {
			cls: 'agent-dashboard-toolbar-button',
			attr: {
				type: 'button',
				'aria-label': '刷新仪表盘',
				'data-tooltip-position': 'top',
			},
		});
		const refreshIcon = refreshButton.createSpan({
			cls: 'agent-dashboard-refresh-icon',
			attr: { 'aria-hidden': 'true' },
		});
		setIcon(refreshIcon, 'refresh-cw');
		refreshButton.createSpan({ text: '刷新' });
		this.registerDomEvent(refreshButton, 'click', () => {
			void this.handleRefresh(refreshButton);
		});
	}

	private renderWelcome(parent: HTMLElement, data: DashboardData): void {
		const welcome = parent.createEl('section', {
			cls: 'agent-dashboard-welcome',
			attr: {
				id: 'agent-dashboard-overview',
				'aria-labelledby': 'agent-dashboard-welcome-title',
			},
		});
		const copy = welcome.createDiv();
		copy.createSpan({ cls: 'agent-dashboard-date-label', text: this.formatDate(new Date()) });
		const welcomeTitle = copy.createEl('h1', { attr: { id: 'agent-dashboard-welcome-title' } });
		welcomeTitle.setText(`${this.greeting()}，${DISPLAY_NAME}`);
		copy.createEl('p', { text: '这里是你的智能体工作概览。今天专注于最重要的事。' });

		const status = welcome.createDiv({ cls: 'agent-dashboard-quiet-status' });
		status.createSpan({ cls: 'agent-dashboard-status-dot', attr: { 'aria-hidden': 'true' } });
		status.createSpan({ text: this.healthStatus(data.vaultHealth.score) });
	}

	private renderActions(parent: HTMLElement): void {
		const section = parent.createEl('section', {
			cls: 'agent-dashboard-actions',
			attr: { 'aria-labelledby': 'agent-dashboard-actions-title' },
		});
		const heading = section.createDiv({ cls: 'agent-dashboard-actions-heading' });
		heading.createEl('h2', { attr: { id: 'agent-dashboard-actions-title' }, text: '快捷操作' });
		this.feedbackEl = heading.createSpan({
			cls: 'agent-dashboard-action-feedback',
			attr: { role: 'status', 'aria-live': 'polite' },
			text: '数据来自当前 Vault。',
		});

		const actionList = section.createDiv({ cls: 'agent-dashboard-action-list' });
		DASHBOARD_ACTIONS.forEach((action) => {
			const button = actionList.createEl('button', {
				cls: 'agent-dashboard-action-button',
				attr: { type: 'button', 'data-action': action.id },
			});
			const icon = button.createSpan({
				cls: 'agent-dashboard-action-icon',
				attr: { 'aria-hidden': 'true' },
			});
			setIcon(icon, action.icon);
			button.createSpan({ cls: 'agent-dashboard-action-label', text: action.label });
			button.createSpan({ cls: 'agent-dashboard-action-state', text: '就绪' });
			this.registerDomEvent(button, 'click', () => {
				void this.handleAction(action, button);
			});
		});

		this.runLogEl = section.createDiv({
			cls: 'agent-dashboard-run-log',
			attr: { role: 'status', 'aria-live': 'polite' },
		});
		this.runLogEl.hidden = true;
	}

	private setRunLog(message: string): void {
		if (!this.runLogEl) {
			return;
		}
		this.runLogEl.setText(message);
		this.runLogEl.hidden = !message;
	}

	private renderStats(parent: HTMLElement, data: DashboardData): void {
		const grid = parent.createEl('section', {
			cls: 'agent-dashboard-metrics-grid',
			attr: { 'aria-label': '核心指标' },
		});
		const metrics = [
			{
				label: 'Vault 健康分',
				value: String(data.vaultHealth.score),
				detail: `${data.vaultHealth.noteCount} 篇笔记 · frontmatter ${this.formatPercent(data.vaultHealth.frontmatterRatio)}`,
				icon: 'activity' as const,
				tone: 'green',
			},
			{
				label: 'Inbox 待处理',
				value: String(data.inboxBacklog.count),
				detail: data.inboxBacklog.oldestDays === null
					? '当前没有待处理文件'
					: `最老 ${data.inboxBacklog.oldestDays} 天`,
				icon: 'inbox' as const,
				tone: 'orange',
			},
			{
				label: '任务流',
				value: `${data.taskFlow.rate}%`,
				detail: `${data.taskFlow.today} 项今日 · ${data.taskFlow.overdue} 项逾期`,
				icon: 'check-check' as const,
				tone: 'green',
			},
		];

		metrics.forEach((metric) => {
			const card = grid.createEl('article', { cls: 'agent-dashboard-metric-card' });
			const topline = card.createDiv({ cls: 'agent-dashboard-metric-topline' });
			topline.createSpan({ text: metric.label });
			const symbol = topline.createSpan({
				cls: `agent-dashboard-metric-symbol symbol-${metric.tone}`,
				attr: { 'aria-hidden': 'true' },
			});
			setIcon(symbol, metric.icon);
			card.createDiv({ cls: 'agent-dashboard-metric-value', text: metric.value });
			const foot = card.createDiv({ cls: 'agent-dashboard-metric-foot' });
			foot.createSpan({
				cls: metric.tone === 'orange' ? 'agent-dashboard-attention' : 'agent-dashboard-positive',
				text: metric.detail,
			});
			foot.createSpan({
				cls: `agent-dashboard-metric-hairline ${metric.tone}`,
				attr: { 'aria-hidden': 'true' },
			});
		});
	}

	private renderHeatmap(parent: HTMLElement, data: DashboardData): void {
		const card = parent.createEl('section', {
			cls: 'agent-dashboard-surface agent-dashboard-activity-card',
			attr: {
				id: 'agent-dashboard-notes',
				'aria-labelledby': 'agent-dashboard-heatmap-title',
			},
		});
		const header = card.createDiv({ cls: 'agent-dashboard-surface-header' });
		const heading = header.createDiv();
		heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: '过去 12 个月' });
		heading.createEl('h2', { attr: { id: 'agent-dashboard-heatmap-title' }, text: '笔记创建活跃度' });
		heading.createEl('p', { text: '根据 Markdown 文件的创建时间统计。' });
		const total = header.createDiv({ cls: 'agent-dashboard-activity-total' });
		total.createEl('strong', { text: String(data.heatmap.activeDays) });
		total.createSpan({ text: ` 个活跃日 · ${this.formatMonthRange(data.heatmap.start, data.heatmap.end)}` });

		const scroll = card.createDiv({ cls: 'agent-dashboard-heatmap-scroll' });
		const frame = scroll.createDiv({ cls: 'agent-dashboard-heatmap-frame' });
		const monthLabels = frame.createDiv({ cls: 'agent-dashboard-month-labels', attr: { 'aria-hidden': 'true' } });
		const heatmapBody = frame.createDiv({ cls: 'agent-dashboard-heatmap-body' });
		const weekdayLabels = heatmapBody.createDiv({ cls: 'agent-dashboard-weekday-labels', attr: { 'aria-hidden': 'true' } });
		['一', '', '三', '', '五', '', '日'].forEach((label) => weekdayLabels.createSpan({ text: label }));
		const grid = heatmapBody.createDiv({
			cls: 'agent-dashboard-heatmap-grid',
			attr: { role: 'grid', 'aria-label': '笔记创建活跃度热力图' },
		});

		const start = this.parseDate(data.heatmap.start);
		const end = this.parseDate(data.heatmap.end);
		const gridStart = new Date(start);
		const offset = (gridStart.getDay() + 6) % 7;
		gridStart.setDate(gridStart.getDate() - offset);
		const maxCount = Math.max(1, ...Object.values(data.heatmap.counts));

		for (let index = 0; index < 53 * 7; index += 1) {
			const date = new Date(gridStart);
			date.setDate(gridStart.getDate() + index);
			const inRange = date >= start && date <= end;
			const dateKey = toDateKey(date);
			const count = inRange ? (data.heatmap.counts[dateKey] ?? 0) : 0;
			const level = inRange ? this.heatLevel(count, maxCount) : 0;
			const label = inRange
				? `${this.formatDate(date)}，创建 ${count} 篇笔记`
				: '不在当前范围内';
			grid.createSpan({
				cls: `agent-dashboard-heat-cell level-${level}`,
				attr: {
					role: 'gridcell',
					'aria-label': label,
					title: label,
				},
			});
		}

		for (
			let monthDate = new Date(start.getFullYear(), start.getMonth(), 1);
			monthDate <= end;
			monthDate.setMonth(monthDate.getMonth() + 1)
		) {
			const daysFromGridStart = Math.floor((monthDate.getTime() - gridStart.getTime()) / DAY_IN_MILLISECONDS);
			const column = Math.floor(daysFromGridStart / 7) + 1;
			const label = monthLabels.createSpan({
				text: monthDate.toLocaleDateString('zh-CN', { month: 'short' }),
			});
			label.setCssProps({ '--agent-month-column': String(column) });
		}

		const footer = card.createDiv({ cls: 'agent-dashboard-activity-footer' });
		footer.createSpan({ text: '颜色深浅代表当天创建的笔记数量。' });
		const legend = footer.createDiv({ cls: 'agent-dashboard-legend', attr: { 'aria-label': '活跃度图例' } });
		legend.createSpan({ text: '少' });
		for (let level = 0; level <= 4; level += 1) {
			legend.createSpan({ cls: `agent-dashboard-heat-cell level-${level}`, attr: { 'aria-hidden': 'true' } });
		}
		legend.createSpan({ text: '多' });
	}

	private renderTasks(parent: HTMLElement, data: DashboardData): void {
		const card = parent.createEl('article', {
			cls: 'agent-dashboard-surface agent-dashboard-list-card',
			attr: {
				id: 'agent-dashboard-tasks',
				'aria-labelledby': 'agent-dashboard-tasks-title',
			},
		});
		const header = card.createDiv({ cls: 'agent-dashboard-surface-header compact' });
		const heading = header.createDiv();
		heading.createSpan({
			cls: 'agent-dashboard-eyebrow',
			text: `今天 · ${String(data.tasks.length).padStart(2, '0')} 项`,
		});
		heading.createEl('h2', { attr: { id: 'agent-dashboard-tasks-title' }, text: '今天的任务' });
		const completed = data.tasks.filter((task) => task.status === 'done').length;
		heading.createEl('p', { text: `${data.tasks.length - completed} 项待处理 · ${completed} 项已完成` });
		const allTasksButton = header.createEl('button', {
			cls: 'agent-dashboard-subtle-button',
			attr: { type: 'button', 'aria-label': '打开任务来源笔记' },
		});
		allTasksButton.createSpan({ text: '打开来源' });
		const arrow = allTasksButton.createSpan({ attr: { 'aria-hidden': 'true' } });
		setIcon(arrow, 'arrow-up-right');
		this.registerDomEvent(allTasksButton, 'click', () => {
			const firstTask = data.tasks[0];
			if (firstTask) {
				void this.openTaskSource(firstTask);
				return;
			}
			this.setFeedback('今天还没有可打开的任务。');
		});

		const list = card.createDiv({ cls: 'agent-dashboard-task-list' });
		this.taskListEl = list;
		if (data.tasks.length === 0) {
			this.renderEmptyState(list, '今天还没有找到任务。');
			return;
		}
		this.taskFilterEmptyEl = list.createDiv({
			cls: 'agent-dashboard-empty-state',
			text: '没有匹配的任务。',
		});
		this.taskFilterEmptyEl.hidden = true;

		data.tasks.forEach((task) => {
			const row = list.createEl('button', {
				cls: 'agent-dashboard-task-row',
				attr: {
					type: 'button',
					'aria-label': `${task.title}，状态：${STATUS_LABELS[task.status]}`,
				},
			});
			row.dataset.searchText = `${task.title} ${task.meta}`;
			const marker = row.createSpan({
				cls: 'agent-dashboard-task-marker',
				attr: { 'aria-hidden': 'true' },
			});
			if (task.status === 'done') {
				setIcon(marker, 'check');
			} else if (task.status === 'doing') {
				setIcon(marker, 'circle-dashed');
			}
			const copy = row.createSpan({ cls: 'agent-dashboard-task-copy' });
			const title = copy.createSpan({ cls: 'agent-dashboard-task-title', text: task.title });
			copy.createSpan({ cls: 'agent-dashboard-task-meta', text: task.meta });
			const badge = row.createSpan({
				cls: 'agent-dashboard-status-badge',
				text: STATUS_LABELS[task.status],
			});
			row.dataset.status = task.status;
			title.toggleClass('is-complete', task.status === 'done');
			badge.setAttr('aria-label', `任务状态：${STATUS_LABELS[task.status]}`);
			this.registerDomEvent(row, 'click', () => {
				void this.openTaskSource(task);
			});
		});
		this.updateSearchVisibility();
	}

	private renderProjectTracker(parent: HTMLElement): void {
		const projectState = {
			projectListEl: this.projectListEl,
			projectTrackerBusy: this.projectTrackerBusy,
		};
		renderProjectTracker(this.buildProjectHost(projectState), parent);
		this.projectListEl = projectState.projectListEl;
		this.projectTrackerBusy = projectState.projectTrackerBusy;
	}

	private buildProjectHost(projectState: { projectListEl: HTMLElement | null; projectTrackerBusy: boolean }): ProjectPageHost {
		return {
			projectTracker: this.projectTracker,
			projectReport: this.projectReport,
			workbenchWrite: this.workbenchWrite,
			boardState: this.projectBoardState,
			get projectListEl() { return projectState.projectListEl; },
			set projectListEl(value) { projectState.projectListEl = value; },
			get projectTrackerBusy() { return projectState.projectTrackerBusy; },
			set projectTrackerBusy(value) { projectState.projectTrackerBusy = value; },
			isClosed: () => this.isClosed,
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			setFeedback: (message) => this.setFeedback(message),
			openNote: (path) => this.openNote(path),
			hasNote: (path) => this.app.vault.getAbstractFileByPath(path) instanceof TFile,
			openSettings: () => {
				this.openProjectSettings();
			},
			formatDate: (date) => this.formatDate(date),
			openExternal: (url) => {
				const win = this.containerEl.ownerDocument.defaultView;
				if (win && win.open) {
					win.open(url, '_blank', 'noopener');
					return;
				}
				this.setFeedback('请手动打开：' + url);
			},
		};
	}

	private renderWikiLayer(parent: HTMLElement): void {
		renderWikiPage({
			app: this.app,
			isClosed: () => this.isClosed,
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			openNote: (path) => this.openNote(path),
			setFeedback: (message) => this.setFeedback(message),
		}, parent);
	}

	private renderMaterialsLayer(parent: HTMLElement): void {
		renderMaterialsPage({
			app: this.app,
			isClosed: () => this.isClosed,
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			openNote: (path) => this.openNote(path),
			setFeedback: (message) => this.setFeedback(message),
		}, parent);
	}

	private renderContentCenter(parent: HTMLElement): void {
		renderContentPage({
			app: this.app,
			searchService: this.searchService,
			contentDraft: this.contentDraft,
			isClosed: () => this.isClosed,
			registerDomEvent: (el, type, callback) => {
				this.registerDomEvent(el, type as 'pointerdown', (event: Event) => callback(event));
			},
			openNote: (path) => this.openNote(path),
			setFeedback: (message) => this.setFeedback(message),
		}, parent);
	}

	private async generateProjectReport(context: RequestContext): Promise<string> {
		const projectState = { projectListEl: this.projectListEl, projectTrackerBusy: this.projectTrackerBusy };
		return generateProjectReport(this.buildProjectHost(projectState), context);
	}
	private async handleRefresh(button: HTMLButtonElement): Promise<void> {
		if (button.disabled) {
			return;
		}
		button.disabled = true;
		button.addClass('is-spinning');
		this.setFeedback('正在刷新 Vault 和外部信息流。');
		try {
			const refreshed = await this.refresh(true);
			if (refreshed && !this.isClosed) {
				this.setFeedback('刷新完成，数据来自当前 Vault。');
			}
		} finally {
			button.disabled = false;
			button.removeClass('is-spinning');
		}
	}

	private async handleAction(action: DashboardAction, button: HTMLButtonElement): Promise<void> {
		if (this.runningAction) {
			this.setFeedback('已有操作正在执行，请稍候。');
			return;
		}

		this.runningAction = action.id;
		button.disabled = true;
		button.addClass('is-queued');
		const state = button.querySelector('.agent-dashboard-action-state');
		new Notice(formatDashboardActionMessage(action.label, 'running'));
		state?.setText('进行中');
		this.setFeedback(`${action.label} 正在执行。`);
		this.setRunLog(
			action.id === 'deep-research' || action.id === 'github-feeds'
				? `正在生成「${action.label}」…（需要调用 AI 模型，可能要 1-3 分钟，请耐心等待）`
				: `正在执行「${action.label}」…`,
		);

		try {
			const context: RequestContext = createRequestContext('user');
			let path: string | null = null;
			switch (action.id) {
				case 'new-diary':
					path = await this.actionService.createDiary(context);
					break;
				case 'deep-research':
					path = await this.actionService.runDeepResearch(context);
					break;
				case 'github-feeds':
					path = await this.generateProjectReport(context);
					break;
				case 'image-understand':
					new ImageUnderstandModal(this.app, this.visionService, context).open();
					return;
				case 'inbox-ingest':
					this.openInboxModal(context);
					return;
				case 'vault-lint':
					path = await this.actionService.runVaultLint(context);
					break;
			}

			const completionMessage = path ? `${action.label} 已完成：${path}` : `${action.label} 已完成。`;
			const refreshed = await this.refresh();
			new Notice(formatDashboardActionMessage(action.label, 'success', path ?? undefined));
			if (refreshed && !this.isClosed) {
				this.setFeedback(completionMessage);
			}
			if (path) {
				this.setRunLog(`完成：${path}`);
				await this.openNote(path);
			} else {
				this.setRunLog('');
			}
		} catch (error) {
			showActionError(error);
			this.setFeedback(`${action.label} 失败：${this.getErrorMessage(error)}`);
			this.setRunLog(`失败：${this.getErrorMessage(error)}`);
		} finally {
			this.runningAction = null;
			button.disabled = false;
			button.removeClass('is-queued');
			state?.setText('就绪');
		}
	}

	private async openNote(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			this.setFeedback(`找不到笔记：${path}`);
			return;
		}
		await this.app.workspace.getLeaf('tab').openFile(file);
	}

	private openInboxModal(context: RequestContext = createRequestContext('user')): void {
		this.setFeedback('等待输入要导入 Inbox 的内容。');
		new InboxIngestModal(this.app, async (content) => {
			const path = await this.actionService.ingestInbox(content, context);
			if (!this.isClosed) {
				this.setFeedback(`已导入：${path}`);
				await this.refresh();
			}
			return path;
		}).open();
	}

	private async openTaskSource(task: DashboardTask): Promise<void> {
		await this.openNote(task.sourcePath);
	}

	private renderEmptyState(parent: HTMLElement, message: string): void {
		parent.createDiv({ cls: 'agent-dashboard-empty-state', text: message });
	}

	private setSyncState(label: string, timestamp: string): void {
		this.liveLabelEl?.setText(label);
		this.syncTimeEl?.setText(`最后同步 ${this.formatTime(timestamp)}`);
		this.sidebarSyncEl?.setText(this.formatTime(timestamp));
	}

	private setFeedback(message: string): void {
		this.feedbackEl?.setText(message);
	}

	private scrollToSection(id: string): void {
		const target = this.contentEl.querySelector<HTMLElement>(`#${id}`);
		target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	private updateSearchVisibility(): void {
		this.updateListSearchVisibility(
			this.taskListEl,
			this.taskFilterEmptyEl,
			'.agent-dashboard-task-row',
		);
		this.updateListSearchVisibility(
			this.feedListEl,
			this.feedFilterEmptyEl,
			'.agent-dashboard-feed-item',
		);
	}

	private updateListSearchVisibility(
		list: HTMLElement | null,
		emptyState: HTMLElement | null,
		rowSelector: string,
	): void {
		if (!list || !emptyState) {
			return;
		}

		let visibleCount = 0;
		list.querySelectorAll<HTMLElement>(rowSelector).forEach((row) => {
			const visible = matchesDashboardQuery(this.searchQuery, [row.dataset.searchText ?? '']);
			row.hidden = !visible;
			row.setAttr('aria-hidden', String(!visible));
			if (visible) {
				visibleCount += 1;
			}
		});
		emptyState.hidden = visibleCount > 0;
	}

	private clearRefreshTimer(): void {
		if (this.refreshTimer === null) {
			return;
		}
		this.containerEl.ownerDocument.defaultView?.clearTimeout(this.refreshTimer);
		this.refreshTimer = null;
	}

	private parseDate(value: string): Date {
		return new Date(`${value}T00:00:00`);
	}

	private formatDate(date: Date): string {
		return date.toLocaleDateString('zh-CN', {
			year: 'numeric',
			month: 'long',
			day: 'numeric',
			weekday: 'long',
		});
	}

	private formatTime(value: string): string {
		const date = new Date(value);
		if (Number.isNaN(date.getTime())) {
			return '--:--';
		}
		return date.toLocaleTimeString('zh-CN', {
			hour: '2-digit',
			minute: '2-digit',
			hour12: false,
		});
	}

	private formatMonthRange(startValue: string, endValue: string): string {
		const start = this.parseDate(startValue);
		const end = this.parseDate(endValue);
		const format = (date: Date): string => date.toLocaleDateString('zh-CN', {
			year: 'numeric',
			month: 'short',
		});
		return `${format(start)} - ${format(end)}`;
	}

	private formatPercent(value: number): string {
		return `${Math.round(value * 100)}%`;
	}

	private heatLevel(count: number, maxCount: number): number {
		if (count <= 0) {
			return 0;
		}
		return Math.min(4, Math.max(1, Math.ceil((count / maxCount) * 4)));
	}

	private healthStatus(score: number): string {
		if (score >= 80) {
			return 'Vault 状态良好';
		}
		if (score >= 60) {
			return 'Vault 状态需要留意';
		}
		return 'Vault 需要整理';
	}

	private getErrorMessage(error: unknown): string {
		return error instanceof Error ? error.message : '未知错误';
	}

	/** 按当前小时返回问候语（5-11 早上好 / 12-17 下午好 / 其他 晚上好）。 */
	private greeting(): string {
		const hour = new Date().getHours();
		if (hour >= 5 && hour < 12) return '早上好';
		if (hour >= 12 && hour < 18) return '下午好';
		return '晚上好';
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}



















