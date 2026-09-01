import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import { createRequestContext } from '../application/requestContext';
import type { SearchService } from '../services/searchService';
import type { ContentDraftService, ContentSource } from '../services/contentDraftService';

export interface ContentPageHost {
	app: App;
	searchService: SearchService;
	contentDraft: ContentDraftService;
	isClosed(): boolean;
	registerDomEvent: (el: HTMLElement, type: string, callback: (event: Event) => void) => void;
	openNote(path: string): Promise<void>;
	setFeedback(message: string): void;
}

interface SourcePick {
	path: string;
	title: string;
}

export function renderContentPage(host: ContentPageHost, parent: HTMLElement): void {
	parent.empty();
	const section = parent.createEl('section');

	const header = section.createDiv({ cls: 'agent-dashboard-actions-heading' });
	const heading = header.createDiv();
	heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'CONTENT PIPELINE' });
	heading.createEl('h2', { text: '内容中心', attr: { style: 'font-size:20px;font-weight:700;' } });
	heading.createEl('p', { text: '选择最多 6 份源文档，配置主题与读者，生成草稿后预览、确认并保存。', attr: { style: 'font-size:13px;color:var(--text-muted);margin-top:4px;' } });

	const layout = section.createDiv({ cls: 'agent-dashboard-content-layout' });

	/* 左：builder */
	const builder = layout.createDiv({ cls: 'agent-dashboard-content-builder' });
	const sources: SourcePick[] = [];
	let query = '';
	let title = '';
	let audience = '';
	let brief = '';
	let includeCards = true;
	let draft = '';
	let generating = false;
	let savedPath = '';

	/* 源选择 */
	const step1 = builder.createDiv({ cls: 'agent-dashboard-content-step' });
	step1.createSpan({ cls: 'agent-dashboard-content-step__num', text: '01' });
	const step1Body = step1.createDiv({ cls: 'agent-dashboard-content-step__body' });
	step1Body.createEl('h3', { text: '选择来源' });
	step1Body.createEl('p', { text: '搜索 Vault 笔记，最多选择 6 份作为素材。' });

	const searchLabel = step1Body.createEl('label', { cls: 'agent-dashboard-content-search' });
	const searchInput = searchLabel.createEl('input', { attr: { type: 'search', placeholder: '搜索笔记标题、路径、标签或正文…', 'aria-label': '搜索源文档' } });
	const resultsEl = step1Body.createDiv({ cls: 'agent-dashboard-content-results' });
	const pickedEl = step1Body.createDiv({ cls: 'agent-dashboard-content-picked' });

	/* 定义输出 */
	const step2 = builder.createDiv({ cls: 'agent-dashboard-content-step' });
	step2.createSpan({ cls: 'agent-dashboard-content-step__num', text: '02' });
	const step2Body = step2.createDiv({ cls: 'agent-dashboard-content-step__body' });
	step2Body.createEl('h3', { text: '定义输出' });
	step2Body.createEl('p', { text: '锁定主题与读者，避免生成偏离。' });

	const titleInput = step2Body.createEl('input', { cls: 'agent-dashboard-content-field', attr: { type: 'text', placeholder: '主题（必填）', 'aria-label': '主题' } });
	const audienceInput = step2Body.createEl('input', { cls: 'agent-dashboard-content-field', attr: { type: 'text', placeholder: '目标读者（可选）', 'aria-label': '目标读者' } });
	const briefInput = step2Body.createEl('textarea', { cls: 'agent-dashboard-content-field agent-dashboard-content-brief', attr: { placeholder: '补充要求（可选），例如：保留反例，语气克制。', 'aria-label': '补充要求', rows: '3' } });
	const cardToggle = step2Body.createEl('label', { cls: 'agent-dashboard-content-toggle' });
	const cardCheck = cardToggle.createEl('input', { attr: { type: 'checkbox' } });
	cardCheck.checked = true;
	cardToggle.createSpan({ text: '生成 6-9 页卡片结构（每页目的、文案与可视化建议）' });

	/* 运行 */
	const runBar = builder.createDiv({ cls: 'agent-dashboard-content-runbar' });
	const runBtn = runBar.createEl('button', { cls: 'agent-dashboard-content-run', attr: { type: 'button' } });
	runBtn.createSpan({ text: '生成草稿' });
	const runHint = runBar.createSpan({ cls: 'agent-dashboard-content-runhint', text: '生成需要调用模型，请先在设置中配置模型。' });

	/* 右：preview */
	const preview = layout.createDiv({ cls: 'agent-dashboard-content-preview' });
	const previewHead = preview.createDiv({ cls: 'agent-dashboard-content-preview__head' });
	previewHead.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'DRAFT PREVIEW' });
	previewHead.createEl('h3', { text: '草稿预览' });
	const previewStatus = preview.createDiv({ cls: 'agent-dashboard-content-preview__status', text: '生成后草稿会出现在这里。' });
	const previewBody = preview.createDiv({ cls: 'agent-dashboard-content-preview__body' });
	const previewActions = preview.createDiv({ cls: 'agent-dashboard-content-preview__actions' });

	const renderPicked = (): void => {
		pickedEl.empty();
		if (sources.length === 0) return;
		pickedEl.createSpan({ text: '已选择 ' + sources.length + ' 份' });
		sources.forEach((source) => {
			const chip = pickedEl.createEl('button', { cls: 'agent-dashboard-content-chip', attr: { type: 'button' } });
			chip.createSpan({ text: source.title });
			host.registerDomEvent(chip, 'click', () => {
				const index = sources.findIndex((s) => s.path === source.path);
				if (index >= 0) sources.splice(index, 1);
				renderPicked();
			});
		});
	};

	const renderResults = (results: Array<{ path: string; title: string; snippet?: string }>): void => {
		resultsEl.empty();
		if (results.length === 0) {
			resultsEl.createDiv({ cls: 'agent-dashboard-empty-state', text: query ? '没有匹配的笔记。' : '输入关键词搜索可选来源。' });
			return;
		}
		results.forEach((result) => {
			const selected = sources.some((s) => s.path === result.path);
			const row = resultsEl.createEl('button', { cls: 'agent-dashboard-content-source' + (selected ? ' is-selected' : ''), attr: { type: 'button' } });
			const copy = row.createDiv({ cls: 'agent-dashboard-content-source__copy' });
			copy.createEl('strong', { text: result.title });
			copy.createSpan({ cls: 'agent-dashboard-content-source__meta', text: result.path });
			row.createSpan({ cls: 'agent-dashboard-content-source__check', text: selected ? '✓' : '＋' });
			host.registerDomEvent(row, 'click', () => {
				const index = sources.findIndex((s) => s.path === result.path);
				if (index >= 0) sources.splice(index, 1);
				else if (sources.length < 6) sources.push({ path: result.path, title: result.title });
				renderResults(results);
				renderPicked();
			});
		});
	};

	const loadSources = (): void => {
		resultsEl.empty();
		resultsEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '正在搜索…' });
		void host.searchService.query({ query, limit: 8, mode: 'keyword', context: createRequestContext('user') }).then((results) => {
			if (host.isClosed()) return;
			renderResults(results.map((r) => ({ path: typeof r.metadata?.open_path === 'string' ? r.metadata.open_path : r.path, title: r.title, snippet: r.snippet })));
		}).catch(() => {
			if (!host.isClosed()) resultsEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '搜索失败。' });
		});
	};

	host.registerDomEvent(searchInput, 'input', () => {
		query = searchInput.value.trim();
		if (!query) { resultsEl.empty(); renderResults([]); return; }
		loadSources();
	});

	host.registerDomEvent(cardCheck, 'change', () => { includeCards = cardCheck.checked; });
	host.registerDomEvent(titleInput, 'input', () => { title = titleInput.value; });
	host.registerDomEvent(audienceInput, 'input', () => { audience = audienceInput.value; });
	host.registerDomEvent(briefInput, 'input', () => { brief = briefInput.value; });

	const renderPreview = (): void => {
		previewBody.empty();
		if (draft) {
			const pre = previewBody.createEl('pre', { cls: 'agent-dashboard-content-preview__markdown' });
			pre.setText(draft);
		} else {
			previewBody.createDiv({ cls: 'agent-dashboard-empty-state', text: '生成后草稿会出现在这里。' });
		}
		previewActions.empty();
		if (draft) {
			const saveBtn = previewActions.createEl('button', { cls: 'agent-dashboard-content-run', attr: { type: 'button' } });
			saveBtn.createSpan({ text: savedPath ? '已保存' : '确认并保存' });
			saveBtn.disabled = Boolean(savedPath);
			host.registerDomEvent(saveBtn, 'click', () => {
				void (async () => {
					try {
						const fileName = '内容草稿-' + (title.trim() || '未命名').replace(/[\\/:*?"<>|]/g, '-').slice(0, 40) + '-' + new Date().toISOString().slice(0, 10) + '.md';
						savedPath = await host.contentDraft.saveDraft(fileName, draft, createRequestContext('user'));
						saveBtn.empty();
						saveBtn.createSpan({ text: '已保存' });
						saveBtn.disabled = true;
						previewStatus.setText('已保存：' + savedPath);
						host.setFeedback('草稿已保存：' + savedPath);
					} catch (error) {
						host.setFeedback('保存失败：' + (error instanceof Error ? error.message : '未知错误'));
					}
				})();
			});
			const openBtn = previewActions.createEl('button', { cls: 'agent-dashboard-subtle-button', attr: { type: 'button' } });
			openBtn.createSpan({ text: '打开草稿' });
			openBtn.disabled = !savedPath;
			host.registerDomEvent(openBtn, 'click', () => { if (savedPath) void host.openNote(savedPath); });
		}
	};

	renderPreview();
	renderPicked();

	host.registerDomEvent(runBtn, 'click', () => {
		if (generating) return;
		if (sources.length === 0) { host.setFeedback('请先选择至少一份源文档。'); return; }
		if (!title.trim()) { host.setFeedback('请填写主题。'); return; }
		generating = true;
		runBtn.disabled = true;
		runBtn.empty();
		runBtn.createSpan({ text: '生成中…' });
		previewStatus.setText('模型正在生成草稿，可能需要 1-3 分钟。');
		void (async () => {
			try {
				const contentSources: ContentSource[] = [];
				for (const source of sources) {
					const file = host.app.vault.getAbstractFileByPath(source.path);
					if (file instanceof TFile) {
						const raw = await host.app.vault.cachedRead(file);
						contentSources.push({ path: source.path, title: source.title, content: raw });
					}
				}
				const result = await host.contentDraft.generateDraft({
					title,
					audience,
					brief,
					includeCards,
					sources: contentSources,
				}, createRequestContext('user'));
				if (result.error) {
					previewStatus.setText('生成失败：' + result.error);
				} else {
					draft = result.draft;
					savedPath = '';
					previewStatus.setText('草稿已生成，请预览后确认保存。');
					renderPreview();
				}
			} catch (error) {
				previewStatus.setText('生成失败：' + (error instanceof Error ? error.message : '未知错误'));
			} finally {
				generating = false;
				runBtn.disabled = false;
				runBtn.empty();
				runBtn.createSpan({ text: '生成草稿' });
			}
		})();
	});
}
