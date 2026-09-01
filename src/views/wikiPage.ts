import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import {
	groupDocsByTopDir,
	sortByUpdatedAtDesc,
	summarizeVaultDocument,
	type DocGroup,
	type VaultDocSummary,
} from '../services/vaultBrowse';

/** 插件自身/生成目录，不出现在 Wiki 层浏览里。 */
const EXCLUDED_TOP_DIRS = new Set(['_workbench', 'dashboard', 'Reports', 'Daily']);

export interface WikiPageHost {
	app: App;
	isClosed(): boolean;
	registerDomEvent: (el: HTMLElement, type: string, callback: (event: Event) => void) => void;
	openNote(path: string): Promise<void>;
	setFeedback(message: string): void;
}

const STATUS_LABELS: Record<string, string> = {
	active: '活跃',
	'needs-review': '待复核',
	needs_review: '待复核',
	deprecated: '已弃用',
	unknown: '未标注',
};

function statusTone(status: string): string {
	if (status === 'active') return 'var(--color-green)';
	if (status === 'needs-review' || status === 'needs_review') return 'var(--color-orange)';
	return 'var(--text-faint)';
}

function formatDate(value: string | null): string {
	if (!value) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }).replace(/\//g, '-');
}

export function renderWikiPage(host: WikiPageHost, parent: HTMLElement): void {
	parent.empty();
	const section = parent.createEl('section');
	const header = section.createDiv({ cls: 'agent-dashboard-actions-heading' });
	const heading = header.createDiv();
	heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'WIKI' });
	heading.createEl('h2', { text: 'Wiki 层', attr: { style: 'font-size:20px;font-weight:700;' } });
	heading.createEl('p', { text: '按顶层目录分组的结构化知识；点击分组卡片筛选，点击文档打开原文。', attr: { style: 'font-size:13px;color:var(--text-muted);margin-top:4px;' } });
	const countEl = header.createDiv({ cls: 'agent-dashboard-collection-count', text: '…' });

	const groupsEl = section.createDiv({ cls: 'agent-dashboard-wiki-groups' });
	const listEl = section.createDiv({ cls: 'agent-dashboard-wiki-list' });
	listEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '正在读取 Vault 笔记…' });

	void loadWiki(host, groupsEl, listEl, countEl);
}

async function loadWiki(host: WikiPageHost, groupsEl: HTMLElement, listEl: HTMLElement, countEl: HTMLElement): Promise<void> {
	const files = host.app.vault.getMarkdownFiles();
	const docs: VaultDocSummary[] = [];
	for (const file of files) {
		if (host.isClosed()) return;
		const top = file.path.replace(/\\/g, '/').split('/')[0] ?? '';
		if (EXCLUDED_TOP_DIRS.has(top)) continue;
		try {
			const raw = await host.app.vault.cachedRead(file);
			docs.push(summarizeVaultDocument(file.path, raw, file.stat.mtime ? new Date(file.stat.mtime).toISOString() : null));
		} catch {
			/* 跳过不可读文件 */
		}
	}
	if (host.isClosed()) return;

	countEl.setText(docs.length + ' ITEMS');
	const groups = groupDocsByTopDir(docs);
	renderGroups(host, groups, groupsEl, listEl, docs);
}

function renderGroups(host: WikiPageHost, groups: DocGroup[], groupsEl: HTMLElement, listEl: HTMLElement, docs: VaultDocSummary[]): void {
	groupsEl.empty();
	let selected: string | null = null;

	const renderList = (): void => {
		const filtered = selected ? docs.filter((doc) => (doc.path.replace(/\\/g, '/').split('/')[0] ?? '') === selected) : docs;
		renderDocList(host, listEl, filtered);
	};

	groups.forEach((group) => {
		const card = groupsEl.createEl('button', { cls: 'agent-dashboard-wiki-group', attr: { type: 'button' } });
		card.createSpan({ cls: 'agent-dashboard-wiki-group__count', text: String(group.count) });
		card.createSpan({ cls: 'agent-dashboard-wiki-group__label', text: group.label });
		host.registerDomEvent(card, 'click', () => {
			if (selected === group.key) {
				selected = null;
				card.classList.remove('is-active');
			} else {
				selected = group.key;
				groupsEl.querySelectorAll('.agent-dashboard-wiki-group').forEach((el) => el.classList.remove('is-active'));
				card.classList.add('is-active');
			}
			renderList();
		});
	});

	renderList();
}

function renderDocList(host: WikiPageHost, listEl: HTMLElement, docs: VaultDocSummary[]): void {
	listEl.empty();
	if (docs.length === 0) {
		listEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '这一层还没有内容。' });
		return;
	}
	const sorted = sortByUpdatedAtDesc(docs);
	const display = sorted.slice(0, 80);
	const remaining = sorted.length - display.length;

	display.forEach((doc) => {
		const row = listEl.createEl('button', { cls: 'agent-dashboard-wiki-row', attr: { type: 'button' } });
		const dot = row.createSpan({ cls: 'agent-dashboard-status-dot', attr: { 'aria-hidden': 'true', style: 'background:' + statusTone(doc.status) + ';' } });
		dot.setText('');
		const copy = row.createDiv({ cls: 'agent-dashboard-wiki-row__copy' });
		copy.createSpan({ cls: 'agent-dashboard-wiki-row__title', text: doc.title });
		const metaParts: string[] = [];
		if (doc.type) metaParts.push(doc.type);
		const tagText = (doc.tags ?? []).slice(0, 2).join(' · ');
		if (tagText) metaParts.push(tagText);
		if (doc.status && doc.status !== 'unknown') metaParts.push(STATUS_LABELS[doc.status] ?? doc.status);
		copy.createSpan({ cls: 'agent-dashboard-wiki-row__meta', text: metaParts.join(' · ') });
		row.createSpan({ cls: 'agent-dashboard-wiki-row__date', text: formatDate(doc.updatedAt) });
		host.registerDomEvent(row, 'click', () => {
			void host.openNote(doc.path);
		});
	});

	if (remaining > 0) {
		listEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '还有 ' + remaining + ' 条，用顶部搜索框定位。' });
	}
}
