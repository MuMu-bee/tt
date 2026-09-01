import { parseVaultDocument } from '../domain/vault-document.ts';

/**
 * 只读的 Vault 浏览纯函数：把解析后的文档聚合成 Wiki 层分组 / 素材层目录树。
 * 不依赖 obsidian，便于单元测试。
 */

export interface VaultDocSummary {
	path: string;
	title: string;
	type: string;
	status: string;
	tags: string[];
	updatedAt: string | null;
}

export interface DocGroup {
	key: string;
	label: string;
	count: number;
	docs: VaultDocSummary[];
}

export interface DirInfo {
	name: string;
	path: string;
	directFileCount: number;
	totalFileCount: number;
	childDirs: string[];
}

function normalizePath(path: string): string {
	return path.replace(/\\/g, '/');
}

function partsOf(path: string): string[] {
	return normalizePath(path).split('/').filter(Boolean);
}

/** 从原始 Markdown 提取展示摘要（type/status/tags/title）。 */
export function summarizeVaultDocument(path: string, raw: string, updatedAt: string | null): VaultDocSummary {
	const doc = parseVaultDocument(path, raw);
	const frontmatter = doc.frontmatter;
	const type = typeof frontmatter.type === 'string' ? frontmatter.type : '';
	const status = typeof frontmatter.status === 'string' ? frontmatter.status : 'unknown';
	return {
		path: doc.path,
		title: doc.title,
		type,
		status,
		tags: doc.tags,
		updatedAt,
	};
}

/** 按顶层目录分组（Wiki 层分组卡片依据）。 */
export function groupDocsByTopDir(docs: VaultDocSummary[]): DocGroup[] {
	const map = new Map<string, VaultDocSummary[]>();
	for (const doc of docs) {
		const top = partsOf(doc.path)[0] ?? '/';
		const list = map.get(top);
		if (list) list.push(doc);
		else map.set(top, [doc]);
	}
	return [...map.entries()]
		.map(([key, items]) => ({ key, label: key, count: items.length, docs: items }))
		.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'zh-CN'));
}

/**
 * 建立目录索引：key 是相对目录路径（'' 表示 Vault 根），
 * directFileCount 是直接文件数，totalFileCount 是含子目录的递归文件数，
 * childDirs 是直接子目录路径列表。
 */
export function buildDirectoryIndex(docs: VaultDocSummary[]): Map<string, DirInfo> {
	const index = new Map<string, DirInfo>();
	const ensure = (path: string): DirInfo => {
		const existing = index.get(path);
		if (existing) return existing;
		const parts = partsOf(path);
		const info: DirInfo = {
			name: parts[parts.length - 1] ?? '',
			path,
			directFileCount: 0,
			totalFileCount: 0,
			childDirs: [],
		};
		index.set(path, info);
		return info;
	};
	ensure('');

	const childSets = new Map<string, Set<string>>();
	for (const doc of docs) {
		const parts = partsOf(doc.path);
		if (parts.length === 0) continue;

		const parentPath = parts.slice(0, -1).join('/');
		const parent = ensure(parentPath);
		parent.directFileCount += 1;
		ensure('').totalFileCount += 1;
		if (parts.length >= 2 && parts[0]) {
			let rootSet = childSets.get('');
			if (!rootSet) {
				rootSet = new Set();
				childSets.set('', rootSet);
			}
			rootSet.add(parts[0]);
		}

		for (let i = 0; i < parts.length - 1; i += 1) {
			const dirPath = parts.slice(0, i + 1).join('/');
			const dir = ensure(dirPath);
			dir.totalFileCount += 1;
			if (i < parts.length - 2) {
				const childPath = parts.slice(0, i + 2).join('/');
				let set = childSets.get(dirPath);
				if (!set) {
					set = new Set();
					childSets.set(dirPath, set);
				}
				set.add(childPath);
			}
		}
	}

	for (const [dirPath, set] of childSets) {
		const info = index.get(dirPath);
		if (info) info.childDirs = [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
	}

	return index;
}

/** 返回从根到当前目录的路径段（用于面包屑）。 */
export function breadcrumbsOf(currentPath: string): string[] {
	const parts = partsOf(currentPath);
	const result: string[] = [];
	let acc = '';
	for (const part of parts) {
		acc = acc ? acc + '/' + part : part;
		result.push(acc);
	}
	return result;
}

/** 按标题/路径/标签/类型/状态做简单包含过滤。 */
export function filterDocs(docs: VaultDocSummary[], query: string): VaultDocSummary[] {
	const normalized = query.trim().toLocaleLowerCase('zh-CN');
	if (!normalized) return docs;
	return docs.filter((doc) => {
		const haystack = [
			doc.title,
			doc.path,
			doc.type,
			doc.status,
			...(doc.tags ?? []),
		]
			.filter(Boolean)
			.join(' ')
			.toLocaleLowerCase('zh-CN');
		return haystack.includes(normalized);
	});
}

/** 按更新时间降序排序，无时间的排最后。 */
export function sortByUpdatedAtDesc(docs: VaultDocSummary[]): VaultDocSummary[] {
	return [...docs].sort((a, b) => {
		const timeA = a.updatedAt ? Date.parse(a.updatedAt) : Number.NaN;
		const timeB = b.updatedAt ? Date.parse(b.updatedAt) : Number.NaN;
		const validA = Number.isFinite(timeA) ? timeA : -Infinity;
		const validB = Number.isFinite(timeB) ? timeB : -Infinity;
		return validB - validA || a.path.localeCompare(b.path, 'zh-CN');
	});
}
