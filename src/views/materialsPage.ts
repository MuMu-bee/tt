import type { App } from 'obsidian';
import {
	buildDirectoryIndex,
	filterDocs,
	sortByUpdatedAtDesc,
	summarizeVaultDocument,
	type VaultDocSummary,
} from '../services/vaultBrowse';

/** 插件自身/生成目录，不出现在素材层浏览里。 */
const EXCLUDED_TOP_DIRS = new Set(['_workbench', 'dashboard', 'Reports', 'Daily']);

export interface MaterialsPageHost {
	app: App;
	isClosed(): boolean;
	registerDomEvent: (el: HTMLElement, type: string, callback: (event: Event) => void) => void;
	openNote(path: string): Promise<void>;
	setFeedback(message: string): void;
}

function parentPathOf(path: string): string {
	const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
	return parts.slice(0, -1).join('/');
}

function formatDate(value: string | null): string {
	if (!value) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }).replace(/\//g, '-');
}

export function renderMaterialsPage(host: MaterialsPageHost, parent: HTMLElement): void {
	parent.empty();
	const section = parent.createEl('section');

	const header = section.createDiv({ cls: 'agent-dashboard-actions-heading' });
	const heading = header.createDiv();
	heading.createSpan({ cls: 'agent-dashboard-eyebrow', text: 'RAW SOURCES' });
	heading.createEl('h2', { text: '素材层', attr: { style: 'font-size:20px;font-weight:700;' } });
	heading.createEl('p', { text: '原始证据按真实文件夹归位；点击文件夹进入，点击文件打开原文。', attr: { style: 'font-size:13px;color:var(--text-muted);margin-top:4px;' } });
	const countEl = header.createDiv({ cls: 'agent-dashboard-collection-count', text: '…' });

	const crumbsEl = section.createDiv({ cls: 'agent-dashboard-materials-breadcrumbs' });
	const searchInput = section.createEl('input', {
		cls: 'agent-dashboard-knowledge-input',
		attr: { type: 'search', placeholder: '搜索当前列表（标题 / 路径 / 标签）', 'aria-label': '搜索素材' },
	});
	const foldersEl = section.createDiv({ cls: 'agent-dashboard-materials-folders' });
	const filesEl = section.createDiv({ cls: 'agent-dashboard-materials-files' });
	filesEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '正在读取 Vault 素材…' });

	void loadMaterials(host, section, countEl, crumbsEl, searchInput, foldersEl, filesEl);
}

async function loadMaterials(
	host: MaterialsPageHost,
	section: HTMLElement,
	countEl: HTMLElement,
	crumbsEl: HTMLElement,
	searchInput: HTMLInputElement,
	foldersEl: HTMLElement,
	filesEl: HTMLElement,
): Promise<void> {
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

	const index = buildDirectoryIndex(docs);
	countEl.setText(docs.length + ' FILES');

	let currentPath = '';
	let query = '';

	const render = (): void => {
		renderBreadcrumbs(host, crumbsEl, currentPath, (targetPath) => { currentPath = targetPath; query = ''; searchInput.value = ''; render(); });
		const dirInfo = index.get(currentPath);
		const childFolders = (dirInfo?.childDirs ?? [])
			.map((childPath) => index.get(childPath))
			.filter((info): info is NonNullable<typeof info> => Boolean(info));

		foldersEl.empty();
		if (childFolders.length > 0) {
			childFolders.forEach((folder) => {
				const card = foldersEl.createEl('button', { cls: 'agent-dashboard-material-folder', attr: { type: 'button' } });
				card.createSpan({ cls: 'agent-dashboard-material-folder__icon', text: '📁' });
				const body = card.createDiv({ cls: 'agent-dashboard-material-folder__body' });
				body.createEl('strong', { text: folder.name });
				body.createSpan({ cls: 'agent-dashboard-material-folder__path', text: folder.path });
				const stats = card.createDiv({ cls: 'agent-dashboard-material-folder__stats' });
				stats.createSpan({ text: folder.totalFileCount + ' 份素材' });
				if (folder.childDirs.length > 0) stats.createSpan({ text: folder.childDirs.length + ' 个子目录' });
				card.createSpan({ cls: 'agent-dashboard-material-folder__arrow', text: '→' });
				host.registerDomEvent(card, 'click', () => { currentPath = folder.path; query = ''; searchInput.value = ''; render(); });
			});
		} else if (!currentPath) {
			foldersEl.createDiv({ cls: 'agent-dashboard-empty-state', text: '这个 Vault 还没有可浏览的素材目录。' });
		}

		const directFiles = docs.filter((doc) => parentPathOf(doc.path) === currentPath);
		const visibleFiles = sortByUpdatedAtDesc(filterDocs(directFiles, query));
		renderFileList(host, filesEl, visibleFiles, currentPath);
	};

	render();

	host.registerDomEvent(searchInput, 'input', () => { query = searchInput.value; render(); });
}

function renderBreadcrumbs(host: MaterialsPageHost, crumbsEl: HTMLElement, currentPath: string, onNavigate: (path: string) => void): void {
	crumbsEl.empty();
	const root = crumbsEl.createEl('button', { cls: 'agent-dashboard-materials-crumb', attr: { type: 'button' } });
	root.createSpan({ text: '素材' });
	host.registerDomEvent(root, 'click', () => onNavigate(''));
	const parts = currentPath ? currentPath.split('/').filter(Boolean) : [];
	let acc = '';
	parts.forEach((part) => {
		acc = acc ? acc + '/' + part : part;
		crumbsEl.createSpan({ cls: 'agent-dashboard-materials-crumb-sep', text: '>' });
		const crumb = crumbsEl.createEl('button', { cls: 'agent-dashboard-materials-crumb', attr: { type: 'button' } });
		crumb.createSpan({ text: part });
		const targetPath = acc;
		host.registerDomEvent(crumb, 'click', () => onNavigate(targetPath));
	});
}

function renderFileList(host: MaterialsPageHost, filesEl: HTMLElement, files: VaultDocSummary[], currentPath: string): void {
	filesEl.empty();
	if (files.length === 0) {
		filesEl.createDiv({ cls: 'agent-dashboard-empty-state', text: currentPath ? '这个文件夹暂时没有素材。' : '新增到真实 Vault 文件夹的内容会自动出现在这里。' });
		return;
	}
	files.forEach((doc) => {
		const row = filesEl.createEl('button', { cls: 'agent-dashboard-material-row', attr: { type: 'button' } });
		const dot = row.createSpan({ cls: 'agent-dashboard-status-dot', attr: { 'aria-hidden': 'true', style: 'background:var(--color-green);' } });
		dot.setText('');
		const copy = row.createDiv({ cls: 'agent-dashboard-material-row__copy' });
		copy.createSpan({ cls: 'agent-dashboard-material-row__title', text: doc.title });
		const metaParts: string[] = [doc.path];
		if (doc.type) metaParts.push(doc.type);
		copy.createSpan({ cls: 'agent-dashboard-material-row__meta', text: metaParts.join(' · ') });
		row.createSpan({ cls: 'agent-dashboard-material-row__date', text: formatDate(doc.updatedAt) });
		host.registerDomEvent(row, 'click', () => { void host.openNote(doc.path); });
	});
}
