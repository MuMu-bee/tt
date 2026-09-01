import { Notice, normalizePath, setIcon } from 'obsidian';
import { createRequestContext, type RequestContext } from '../application/requestContext';
import type {
	ProjectGroup,
	ProjectTrackerSettings,
	RepoSnapshot,
	StarPoint,
} from '../data/dashboardTypes';
import type { ProjectCheckResult, ProjectTracker } from '../services/projectTracker';
import type { ProjectReportService } from '../services/projectReportService';
import type { WorkbenchWriteService } from '../services/workbenchWriteService';
import { showActionError } from '../services/agentActionService';
import { buildMergedWeeklySummary, previousVersionTag, recentStarPoints, type ReleaseNote } from '../application/githubTracker';
import { releaseFingerprint } from '../utils/releaseFingerprint';

export type ProjectBoardTab = 'all' | 'updates' | 'stale' | 'paused';

export interface ProjectBoardState {
	tab: ProjectBoardTab;
	mergeWeekly: boolean;
	search: string;
	series: string;
}

export const DEFAULT_PROJECT_BOARD_STATE: ProjectBoardState = {
	tab: 'all',
	mergeWeekly: false,
	search: '',
	series: '',
};

export interface ProjectPageHost {
	projectTracker: ProjectTracker;
	projectReport: ProjectReportService;
	workbenchWrite: WorkbenchWriteService;
	boardState: ProjectBoardState;
	projectListEl: HTMLElement | null;
	projectTrackerBusy: boolean;
	isClosed(): boolean;
	registerDomEvent: (el: HTMLElement, type: string, callback: (event: Event) => void) => void;
	setFeedback(message: string): void;
	openNote(path: string): Promise<void>;
	hasNote(path: string): boolean;
	formatDate(date: Date): string;
	openExternal(url: string): void;
	openSettings(): void;
}

const boardResultsCache = new WeakMap<ProjectTracker, ProjectCheckResult[]>();
const boardLoadGeneration = new WeakMap<ProjectTracker, number>();

/** 各项目 NEW 折叠块的展开状态(跨重渲染保留),键为 repo。 */
const expandedRepos = new Map<string, boolean>();

/** 版本摘要单飞去重:键 = repo + 指纹,同一时刻只发一次模型调用。 */
const releaseNotesInflight = new Map<string, Promise<{ notes: ReleaseNote[]; error?: string }>>();

const SUMMARY_MAX_CONCURRENCY = 2;
let summaryActive = 0;
const summaryPending: Array<() => Promise<void>> = [];

function pumpSummaryQueue(): void {
	while (summaryActive < SUMMARY_MAX_CONCURRENCY && summaryPending.length > 0) {
		const task = summaryPending.shift()!;
		summaryActive += 1;
		void task().finally(() => {
			summaryActive -= 1;
			pumpSummaryQueue();
		});
	}
}

/** 受限并发摘要队列(上限 2):vs 摘要与版本摘要共用,避免逐卡串行等 LLM。 */
function enqueueSummary(task: () => Promise<void>): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		summaryPending.push(() => task().then(resolve, reject));
		pumpSummaryQueue();
	});
}

export function renderProjectTracker(host: ProjectPageHost, parent: HTMLElement): void {
	parent.empty();
	const board = parent.createDiv({ cls: 'agent-dashboard-project-board' });
	host.projectListEl = board;

	renderBoardHeader(host, board);
	const toolbar = board.createDiv({ cls: 'agent-dashboard-project-toolbar' });
	const groupsEl = board.createDiv({ cls: 'agent-dashboard-project-groups' });

	renderStatusTabs(host, toolbar, groupsEl);
	renderControls(host, toolbar, groupsEl);

	void loadBoard(host, groupsEl, false);
}

function renderBoardHeader(host: ProjectPageHost, board: HTMLElement): void {
	const header = board.createDiv({ cls: 'agent-dashboard-project-board__header' });
	const copy = header.createDiv();
	copy.createEl('h1', { text: '项目追踪' });
	copy.createEl('p', { text: '按关注优先级分组，跟踪你关注的 GitHub 项目更新、版本与讨论。' });
}

function renderStatusTabs(host: ProjectPageHost, toolbar: HTMLElement, groupsEl: HTMLElement): void {
	const tabs: { id: ProjectBoardTab; label: string }[] = [
		{ id: 'all', label: '全部' },
		{ id: 'updates', label: '有更新' },
		{ id: 'stale', label: '久未检查' },
		{ id: 'paused', label: '已暂停' },
	];
	const tabBar = toolbar.createDiv({ cls: 'agent-dashboard-project-tabs' });
	tabs.forEach((tab) => {
		const button = tabBar.createEl('button', {
			cls: 'agent-dashboard-project-tab' + (host.boardState.tab === tab.id ? ' is-active' : ''),
			attr: { type: 'button', 'aria-pressed': String(host.boardState.tab === tab.id) },
		});
		button.createSpan({ text: tab.label });
		host.registerDomEvent(button, 'click', () => {
			host.boardState.tab = tab.id;
			tabBar.querySelectorAll<HTMLElement>('.agent-dashboard-project-tab').forEach((el) => {
				el.classList.toggle('is-active', el === button);
				el.setAttr('aria-pressed', String(el === button));
			});
			renderBoardFromCache(host, groupsEl);
		});
	});
}

function renderControls(host: ProjectPageHost, toolbar: HTMLElement, groupsEl: HTMLElement): void {
	const controls = toolbar.createDiv({ cls: 'agent-dashboard-project-controls' });

	const mergeLabel = controls.createEl('label', { cls: 'agent-dashboard-project-toggle' });
	const mergeInput = mergeLabel.createEl('input', { attr: { type: 'checkbox' } });
	mergeInput.checked = host.boardState.mergeWeekly;
	mergeLabel.createSpan({ text: '合并周报' });
	host.registerDomEvent(mergeInput, 'change', () => {
		host.boardState.mergeWeekly = mergeInput.checked;
		renderBoardFromCache(host, groupsEl);
	});

	const search = controls.createEl('input', {
		cls: 'agent-dashboard-project-search',
		attr: { type: 'search', placeholder: '搜索项目、标签、关键字', 'aria-label': '搜索项目' },
	});
	search.value = host.boardState.search;
	host.registerDomEvent(search, 'input', () => {
		host.boardState.search = search.value;
		renderBoardFromCache(host, groupsEl);
	});

	const series = controls.createEl('select', {
		cls: 'agent-dashboard-project-series',
		attr: { 'aria-label': '系列筛选' },
	});
	updateSeriesOptions(host, series);
	series.value = host.boardState.series;
	host.registerDomEvent(series, 'change', () => {
		host.boardState.series = series.value;
		renderBoardFromCache(host, groupsEl);
	});

	const settings = controls.createEl('button', {
		cls: 'agent-dashboard-subtle-button',
		attr: { type: 'button', 'aria-label': '项目追踪设置' },
	});
	settings.createSpan({ text: '设置' });
	host.registerDomEvent(settings, 'click', () => {
		host.openSettings();
	});

	const refresh = controls.createEl('button', {
		cls: 'agent-dashboard-subtle-button',
		attr: { type: 'button', 'aria-label': '刷新项目追踪' },
	});
	refresh.createSpan({ text: '刷新' });
	host.registerDomEvent(refresh, 'click', () => {
		refresh.disabled = true;
		void loadBoard(host, groupsEl, true).finally(() => { refresh.disabled = false; });
	});

	const sink = controls.createEl('button', {
		cls: 'agent-dashboard-subtle-button',
		attr: { type: 'button', 'aria-label': '写入项目笔记' },
	});
	sink.createSpan({ text: '沉淀笔记' });
	host.registerDomEvent(sink, 'click', () => {
		sink.disabled = true;
		void sinkProjectNotes(host)
			.then((indexPath) => {
				new Notice('项目笔记已更新：' + indexPath);
				void host.openNote(indexPath);
			})
			.catch((error: unknown) => showActionError(error))
			.finally(() => { sink.disabled = false; });
	});
}

function updateSeriesOptions(host: ProjectPageHost, select: HTMLSelectElement): void {
	const cached = boardResultsCache.get(host.projectTracker);
	const projects = cached?.map((result) => result.project) ?? host.projectTracker.getProjects();
	const seriesList = Array.from(new Set(projects.map((project) => project.series || '未分类').filter(Boolean)));
	select.empty();
	select.createEl('option', { attr: { value: '' }, text: '全部系列' });
	seriesList.forEach((series) => select.createEl('option', { attr: { value: series }, text: series }));
}

/** 加载看板:缓存先行(有旧看板保留并后台刷新),无缓存才显示占位;失败保留旧看板并提供重试。 */
async function loadBoard(host: ProjectPageHost, groupsEl: HTMLElement, force: boolean): Promise<void> {
	const generation = (boardLoadGeneration.get(host.projectTracker) ?? 0) + 1;
	boardLoadGeneration.set(host.projectTracker, generation);
	if (host.isClosed()) return;
	if (host.projectTrackerBusy) {
		/* 已有内容保留;仅无内容时给出后台检查提示 */
		if (!boardResultsCache.has(host.projectTracker)) {
			groupsEl.empty();
			groupsEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '正在检查项目动态…' });
		}
		return;
	}
	host.projectTrackerBusy = true;
	/* 缓存先行:无旧看板时先显示轻量加载占位,不整页吞掉已有内容 */
	if (!boardResultsCache.has(host.projectTracker)) {
		groupsEl.empty();
		groupsEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '正在检查项目动态…' });
	}
	try {
		const results = await host.projectTracker.checkAll(force);
		if (host.isClosed() || generation !== boardLoadGeneration.get(host.projectTracker)) return;
		boardResultsCache.set(host.projectTracker, results);
		const seriesSelect = groupsEl.parentElement?.querySelector<HTMLSelectElement>('.agent-dashboard-project-series');
		if (seriesSelect) {
			updateSeriesOptions(host, seriesSelect);
			seriesSelect.value = host.boardState.series;
		}
		renderBoard(host, groupsEl, results);
	} catch (error) {
		if (!host.isClosed() && generation === boardLoadGeneration.get(host.projectTracker)) {
			const cached = boardResultsCache.get(host.projectTracker);
			if (cached) {
				/* 保留旧看板,顶部加可重试错误条 */
				renderBoard(host, groupsEl, cached);
				addBoardErrorBar(host, groupsEl, error);
			} else {
				renderBoardError(host, groupsEl, error);
			}
		}
	} finally {
		if (generation === boardLoadGeneration.get(host.projectTracker)) {
			host.projectTrackerBusy = false;
		}
	}
}

function addBoardErrorBar(host: ProjectPageHost, groupsEl: HTMLElement, error: unknown): void {
	const bar = groupsEl.createDiv({ cls: 'agent-dashboard-project-board-error' });
	bar.createSpan({ text: '后台更新失败：' + (error instanceof Error ? error.message : '未知错误') });
	const retry = bar.createEl('button', { cls: 'agent-dashboard-subtle-button', attr: { type: 'button' } });
	retry.createSpan({ text: '重试' });
	host.registerDomEvent(retry, 'click', () => { void loadBoard(host, groupsEl, true); });
}

function renderBoardError(host: ProjectPageHost, groupsEl: HTMLElement, error: unknown): void {
	groupsEl.empty();
	const box = groupsEl.createDiv({ cls: 'agent-dashboard-project-board-error' });
	box.createSpan({ text: '项目动态加载失败：' + (error instanceof Error ? error.message : '未知错误') });
	const retry = box.createEl('button', { cls: 'agent-dashboard-subtle-button', attr: { type: 'button' } });
	retry.createSpan({ text: '重试' });
	host.registerDomEvent(retry, 'click', () => { void loadBoard(host, groupsEl, true); });
}

function renderBoardFromCache(host: ProjectPageHost, groupsEl: HTMLElement): void {
	const results = boardResultsCache.get(host.projectTracker);
	if (!results) {
		void loadBoard(host, groupsEl, false);
		return;
	}
	renderBoard(host, groupsEl, results);
}

function renderBoard(host: ProjectPageHost, groupsEl: HTMLElement, results: ProjectCheckResult[]): void {
	groupsEl.empty();
	const settings = host.projectTracker.getSettings();
	const groups = [...settings.groups].sort((a, b) => a.order - b.order);
	const visible = results.filter((result) => matchesBoard(host, result, settings));
	if (visible.length === 0) {
		groupsEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '没有匹配的项目。' });
		return;
	}

	groups.forEach((group) => {
		const cards = visible.filter((result) => result.project.groupId === group.id);
		if (cards.length === 0) return;
		const section = groupsEl.createEl('section', { cls: 'agent-dashboard-project-group' });
		const header = section.createDiv({ cls: 'agent-dashboard-project-group__header' });
		const parsed = parseGroupName(group.name, group.order);
		const title = header.createDiv({ cls: 'agent-dashboard-project-group__title' });
		title.createSpan({ cls: 'agent-dashboard-project-group__index', text: parsed.index });
		title.createSpan({ cls: 'agent-dashboard-project-group__name', text: parsed.name });
		if (parsed.sub) title.createSpan({ cls: 'agent-dashboard-project-group__sub', text: parsed.sub });
		const meta = header.createDiv({ cls: 'agent-dashboard-project-group__meta' });
		meta.createSpan({ text: String(cards.length) + ' 条 · 本周 ' });
		meta.createEl('b', { text: '+' + String(weeklyNewCount(cards)) });
		const grid = section.createDiv({ cls: 'agent-dashboard-project-grid' });
		cards.forEach((result) => renderProjectCard(host, grid, result, group));
	});
}

function matchesBoard(host: ProjectPageHost, result: ProjectCheckResult, settings: ProjectTrackerSettings): boolean {
	const state = host.boardState;
	if (state.tab !== 'all') {
		const status = projectStatus(result, settings.staleAfterDays);
		if (status !== state.tab) return false;
	}
	if (state.series && (result.project.series || '未分类') !== state.series) return false;
	if (state.search.trim()) {
		const query = state.search.trim().toLowerCase();
		const haystack = (result.project.repo + ' ' + (result.project.series || '') + ' ' + result.snapshot.description).toLowerCase();
		if (!haystack.includes(query)) return false;
	}
	return true;
}

type ProjectCardStatus = 'updates' | 'stale' | 'paused' | 'normal';

function projectStatus(result: ProjectCheckResult, staleAfterDays: number): ProjectCardStatus {
	if (!result.project.enabled) return 'paused';
	if (result.increments.length > 0) return 'updates';
	const lastSeen = Date.parse(result.baseline.lastSeenAt);
	const ageDays = Number.isFinite(lastSeen) ? (Date.now() - lastSeen) / 86_400_000 : Number.POSITIVE_INFINITY;
	return ageDays > staleAfterDays ? 'stale' : 'normal';
}

function renderProjectCard(host: ProjectPageHost, grid: HTMLElement, result: ProjectCheckResult, group: ProjectGroup): void {
	const { snapshot } = result;
	const card = grid.createEl('article', { cls: 'agent-dashboard-project-card' });

	const top = card.createDiv({ cls: 'agent-dashboard-project-card__top' });
	const groupLabel = top.createDiv({ cls: 'agent-dashboard-project-card__group' });
	groupLabel.createSpan({ cls: 'agent-dashboard-project-dot dot-' + group.dotColor });
	groupLabel.createSpan({ cls: 'agent-dashboard-project-card__group-name', text: parseGroupName(group.name, group.order).name });
	top.createSpan({ cls: 'agent-dashboard-project-card__ep', text: 'NO EP.' });

	const body = card.createDiv({ cls: 'agent-dashboard-project-card__body' });
	body.createEl('strong', { cls: 'agent-dashboard-project-card__name', text: snapshot.fullName });
	const summaryRow = body.createDiv({ cls: 'agent-dashboard-project-card__summary' });
	const vs = previousVersionTag(snapshot, result.previousBaseline);
	summaryRow.createSpan({ cls: 'agent-dashboard-project-card__vs', text: 'vs ' + vs });
	const summaryText = summaryRow.createSpan({ cls: 'agent-dashboard-project-card__summary-text', text: '正在生成摘要…' });
	void loadVsSummary(host, result, summaryText);

	const meta = card.createDiv({ cls: 'agent-dashboard-project-card__meta' });
	meta.createSpan({ cls: 'agent-dashboard-project-card__stars', text: '★ ' + formatStars(snapshot.stars) });
	const spark = meta.createSpan({ cls: 'agent-dashboard-project-card__spark' });
	renderSparkline(spark, result.baseline.starHistory);
	meta.createSpan({ cls: 'agent-dashboard-project-card__version', text: snapshot.releases[0]?.tag ?? '—' });

	renderNewBlock(host, card, result, vs);

	const footer = card.createDiv({ cls: 'agent-dashboard-project-card__footer' });
	footer.createSpan({ cls: 'agent-dashboard-project-card__updated', text: shortDate(snapshot.updatedAt || snapshot.fetchedAt) + ' · 更新' });
	const read = footer.createEl('button', { cls: 'agent-dashboard-project-card__read', attr: { type: 'button' } });
	read.createSpan({ text: '详细原文' });
	read.createSpan({ text: ' ↗' });
	host.registerDomEvent(read, 'click', () => { void openReadSelection(host, result); });
}

function renderNewBlock(host: ProjectPageHost, card: HTMLElement, result: ProjectCheckResult, vs: string): void {
	const { snapshot, increments } = result;
	if (snapshot.releases.length === 0 && snapshot.commits.length === 0 && snapshot.issues.length === 0) return;
	const merged = host.boardState.mergeWeekly;
	const repo = result.project.repo;
	const expanded = merged || expandedRepos.get(repo) === true;
	const block = card.createDiv({ cls: 'agent-dashboard-project-new' + (merged ? ' is-merged' : '') });
	const header = block.createEl('button', { cls: 'agent-dashboard-project-new__header', attr: { type: 'button', 'aria-expanded': String(expanded) } });
	header.createSpan({ cls: 'agent-dashboard-project-new__chip', text: 'NEW' });
	const label = header.createSpan({ cls: 'agent-dashboard-project-new__label' });
	const count = header.createSpan({ cls: 'agent-dashboard-project-new__count' });
	const arrow = header.createSpan({ cls: 'agent-dashboard-project-new__arrow' });
	const body = block.createDiv({ cls: 'agent-dashboard-project-new__body' });
	const bodyInner = body.createDiv({ cls: 'agent-dashboard-project-new__body-inner' });

	label.createSpan({ text: merged ? '本周合并' : (increments.some((item) => item.kind === 'commit') ? '近期重要更新' : '近期版本更新') });
	count.createSpan({ text: merged ? '（' + String(increments.length) + ' 项）' : '（' + String(projectVersionCount(snapshot)) + ' 个版本）' });
	body.classList.toggle('is-expanded', expanded);
	if (merged) {
		/* merged 模式是确定性本地摘要,零 LLM */
		bodyInner.createDiv({ cls: 'agent-dashboard-project-new__merged', text: buildMergedWeeklySummary(result.increments) });
		setIcon(arrow, 'chevron-down');
	} else {
		/* 非 merged:先渲染本地版本行(零成本);折叠时不调 LLM,首次展开才生成 */
		renderLocalVersionLines(bodyInner, snapshot);
		setIcon(arrow, expanded ? 'chevron-down' : 'chevron-right');
		if (expanded) void loadReleaseNotes(host, result, bodyInner);
	}

	host.registerDomEvent(header, 'click', () => {
		const next = !body.classList.contains('is-expanded');
		body.classList.toggle('is-expanded', next);
		expandedRepos.set(repo, next);
		setIcon(arrow, next ? 'chevron-down' : 'chevron-right');
		header.setAttr('aria-expanded', String(next));
		if (next && !merged) void loadReleaseNotes(host, result, bodyInner);
	});
}

/** 本地版本行:零成本先渲染(版本 tag/日期 + 发布说明首 120 字,无发布则取最近提交)。 */
function renderLocalVersionLines(bodyInner: HTMLElement, snapshot: RepoSnapshot): void {
	const releases = snapshot.releases.slice(0, 3);
	const rows = releases.length > 0
		? releases.map((release) => ({ tag: release.tag, date: release.publishedAt, text: release.body?.replace(/\s+/gu, ' ').trim().slice(0, 120) || '（无发布说明）' }))
		: snapshot.commits.slice(0, 5).map((commit) => ({ tag: '最近', date: commit.date, text: commit.message.trim().slice(0, 120) }));
	rows.forEach((row) => {
		const version = bodyInner.createDiv({ cls: 'agent-dashboard-project-new__version' });
		const title = version.createDiv({ cls: 'agent-dashboard-project-new__version-title' });
		title.createSpan({ cls: 'agent-dashboard-project-new__version-tag', text: row.tag });
		if (row.date) title.createSpan({ cls: 'agent-dashboard-project-new__version-date', text: shortDate(row.date) });
		version.createDiv({ cls: 'agent-dashboard-project-new__version-summary', text: row.text });
	});
}

function projectVersionCount(snapshot: RepoSnapshot): number {
	return snapshot.releases.length > 0 ? snapshot.releases.slice(0, 3).length : 1;
}

/** 版本摘要:缓存命中 → 秒出;未命中 → 单飞 + 受限并发池生成;失败保留可重试。 */
async function loadReleaseNotes(host: ProjectPageHost, result: ProjectCheckResult, bodyInner: HTMLElement): Promise<void> {
	const snapshot = result.snapshot;
	const repo = result.project.repo;
	const fingerprint = releaseFingerprint(snapshot);
	const cacheKey = repo + '\u0000' + fingerprint;
	try {
		const cached = await host.projectTracker.readReleaseNotes(repo);
		if (!host.isClosed() && cached && cached.fingerprint === fingerprint && cached.notes.length > 0) {
			renderReleaseNotes(bodyInner, cached.notes);
			return;
		}
	} catch { /* 缓存读失败不阻塞生成 */ }
	let inflight = releaseNotesInflight.get(cacheKey);
	if (!inflight) {
		inflight = (async () => {
			const generated = await host.projectReport.generateReleaseNotes(snapshot, createRequestContext('background-task'));
			if (!generated.error && generated.notes.length > 0) {
				await host.projectTracker.writeReleaseNotes(repo, fingerprint, generated.notes);
			}
			return generated;
		})();
		releaseNotesInflight.set(cacheKey, inflight);
		void inflight.finally(() => { releaseNotesInflight.delete(cacheKey); }).catch(() => undefined);
	}
	const loading = bodyInner.createDiv({ cls: 'agent-dashboard-project-new__loading', text: '正在生成中文更新摘要…' });
	try {
		const generated = await inflight;
		if (host.isClosed()) return;
		if (generated.error || generated.notes.length === 0) {
			renderReleaseNotesFailure(host, bodyInner, result);
			return;
		}
		renderReleaseNotes(bodyInner, generated.notes);
	} catch {
		if (!host.isClosed()) renderReleaseNotesFailure(host, bodyInner, result);
	} finally {
		loading.remove();
	}
}

function renderReleaseNotes(bodyInner: HTMLElement, notes: ReleaseNote[]): void {
	bodyInner.empty();
	if (notes.length === 0) {
		bodyInner.createDiv({ cls: 'agent-dashboard-project-new__merged', text: '暂无各版本的中文更新摘要。' });
		return;
	}
	notes.forEach((note) => {
		const row = bodyInner.createDiv({ cls: 'agent-dashboard-project-new__version' });
		const title = row.createDiv({ cls: 'agent-dashboard-project-new__version-title' });
		title.createSpan({ cls: 'agent-dashboard-project-new__version-tag', text: note.tag || '最近' });
		if (note.date) title.createSpan({ cls: 'agent-dashboard-project-new__version-date', text: shortDate(note.date) });
		row.createDiv({ cls: 'agent-dashboard-project-new__version-summary', text: note.summary });
	});
}

function renderReleaseNotesFailure(host: ProjectPageHost, bodyInner: HTMLElement, result: ProjectCheckResult): void {
	bodyInner.empty();
	const row = bodyInner.createDiv({ cls: 'agent-dashboard-project-new__version' });
	row.createDiv({ cls: 'agent-dashboard-project-new__version-summary', text: '摘要生成失败（请检查模型配置）。' });
	const retry = row.createEl('button', { cls: 'agent-dashboard-subtle-button', attr: { type: 'button' } });
	retry.createSpan({ text: '重试' });
	host.registerDomEvent(retry, 'click', () => { void loadReleaseNotes(host, result, bodyInner); });
}

function parseGroupName(name: string, order: number): { index: string; name: string; sub: string } {
	const match = name.match(/^(\d{2})\s+(.+?)\s*·\s*(.+)$/u);
	if (match) return { index: match[1] ?? String(order).padStart(2, '0'), name: match[2] ?? name, sub: match[3] ?? '' };
	return { index: String(order).padStart(2, '0'), name, sub: '' };
}

function weeklyNewCount(cards: ProjectCheckResult[]): number {
	const now = Date.now();
	return cards.reduce((total, card) => total + card.increments.filter((item) => {
		const time = Date.parse(item.date);
		return Number.isFinite(time) && now - time >= 0 && now - time <= 7 * 86_400_000;
	}).length, 0);
}

function loadVsSummary(host: ProjectPageHost, result: ProjectCheckResult, el: HTMLElement): Promise<void> {
	return enqueueSummary(async () => {
		const currentTag = result.snapshot.releases[0]?.tag;
		try {
			const cached = await host.projectTracker.readSummary(result.project.repo);
			if (cached && (!currentTag || cached.version === currentTag)) {
				el.setText(cleanVsSummary(cached.text));
				return;
			}
			const generated = await host.projectReport.generateVsSummary(
				result.snapshot,
				result.previousBaseline,
				result.increments,
				createRequestContext('background-task'),
			);
			if (host.isClosed()) return;
			const text = generated.summary || 'vs 上一版本 · 本次无实质更新';
			await host.projectTracker.writeSummary(result.project.repo, text, currentTag);
			el.setText(cleanVsSummary(text));
		} catch {
			if (!host.isClosed()) el.setText('vs 上一版本 · 摘要生成失败（请检查模型配置）');
		}
	});
}

async function openReadSelection(host: ProjectPageHost, result: ProjectCheckResult): Promise<void> {
	const settings = host.projectTracker.getSettings();
	const notePath = normalizePath(settings.noteFolder + '/' + result.project.repo.replace('/', '-') + '.md');
	if (host.hasNote(notePath)) {
		await host.openNote(notePath);
		return;
	}
	host.openExternal('https://github.com/' + result.project.repo);
}

async function sinkProjectNotes(host: ProjectPageHost): Promise<string> {
	const results = boardResultsCache.get(host.projectTracker) ?? await host.projectTracker.checkAll(true);
	const settings = host.projectTracker.getSettings();
	const groups = host.projectTracker.getGroups();
	const context = createRequestContext('user');

	for (const result of results) {
		const group = groups.find((candidate) => candidate.id === result.project.groupId);
		const currentTag = result.snapshot.releases[0]?.tag;
		const cached = await host.projectTracker.readSummary(result.project.repo);
		let summary = cached && (!currentTag || cached.version === currentTag) ? cached.text : '';
		if (!summary) {
			const generated = await host.projectReport.generateVsSummary(result.snapshot, result.previousBaseline, result.increments, context);
			summary = generated.summary || buildMergedWeeklySummary(result.increments);
			await host.projectTracker.writeSummary(result.project.repo, summary, currentTag);
		}
		await host.projectReport.writeProjectChangelog(result.project, group, result.snapshot, result.increments, summary, settings.noteFolder);
	}
	return host.projectReport.writeGlobalIndex(results, groups, settings.noteFolder);
}

export async function generateProjectReport(host: ProjectPageHost, context: RequestContext): Promise<string> {
	const results = await host.projectTracker.checkAll(true);
	const parts: string[] = [];
	for (const result of results) {
		const generated = await host.projectReport.generateReport(result.snapshot, context);
		if (generated.report) {
			parts.push('# ' + result.snapshot.fullName + '\n\n' + generated.report);
		} else if (generated.error) {
			parts.push('# ' + result.snapshot.fullName + '\n\n> ' + generated.error);
		}
	}
	if (parts.length === 0) throw new Error('没有可生成的报告内容');
	const date = new Date();
	const stamp = [
		date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0'),
		String(date.getHours()).padStart(2, '0') + '-' + String(date.getMinutes()).padStart(2, '0') + '-' + String(date.getSeconds()).padStart(2, '0'),
	].join('-');
	const path = normalizePath('Reports/项目动态-' + stamp + '.md');
	const written = await host.workbenchWrite.writeGenerated({
		path,
		content: parts.join('\n\n---\n\n') + '\n',
		kind: 'project',
		context,
	});
	if (written.status === 'failed') throw new Error(written.error_code ?? '项目报告写入失败');
	return written.path;
}

function renderSparkline(parent: HTMLElement, history: StarPoint[]): void {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = parent.ownerDocument.createElementNS(ns, 'svg');
	svg.setAttribute('class', 'agent-dashboard-project-spark');
	svg.setAttribute('viewBox', '0 0 100 28');
	svg.setAttribute('preserveAspectRatio', 'none');
	svg.setAttribute('aria-hidden', 'true');
	let points = recentStarPoints(history);
	if (points.length === 0) {
		parent.setText('—');
		return;
	}
	if (points.length < 5) {
		const last = points[points.length - 1] ?? { date: '', stars: 0 };
		points = [...points, ...Array.from({ length: 5 - points.length }, () => last)];
	}
	const values = points.map((point) => point.stars);
	const min = Math.min(...values);
	const max = Math.max(...values);
	const range = max - min || 1;
	const coords = values.map((value, index) => {
		const x = points.length === 1 ? 50 : (index / (points.length - 1)) * 100;
		const y = 24 - ((value - min) / range) * 20;
		return x.toFixed(1) + ',' + y.toFixed(1);
	});
	if (points.length === 1) {
		const circle = parent.ownerDocument.createElementNS(ns, 'circle');
		circle.setAttribute('cx', '50');
		circle.setAttribute('cy', String(Number(coords[0]?.split(',')[1] ?? '12')));
		circle.setAttribute('r', '3');
		circle.setAttribute('fill', 'var(--color-green)');
		svg.appendChild(circle);
	} else {
		const polyline = parent.ownerDocument.createElementNS(ns, 'polyline');
		polyline.setAttribute('points', coords.join(' '));
		const rising = (values[values.length - 1] ?? 0) >= (values[0] ?? 0);
		polyline.setAttribute('fill', 'none');
		polyline.setAttribute('stroke', rising ? 'var(--color-green)' : 'var(--color-red)');
		polyline.setAttribute('stroke-width', '2');
		polyline.setAttribute('stroke-linecap', 'round');
		polyline.setAttribute('stroke-linejoin', 'round');
		svg.appendChild(polyline);
	}
	parent.appendChild(svg);
}

function formatStars(stars: number): string {
	if (stars >= 1000) return (stars / 1000).toFixed(1).replace('.0', '') + 'k';
	return String(stars);
}

function shortDate(value: string): string {
	if (!value) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return value.slice(0, 5);
	return String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

function cleanVsSummary(text: string): string {
	return text.replace(/^vs\s+[^\s·]+\s*·\s*/u, '').trim();
}




