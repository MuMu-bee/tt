import type { RepoSnapshot } from '../data/dashboardTypes';

/**
 * 版本摘要指纹:由「最近版本 tag 集 + 最近提交 message 集」确定性生成。
 * 数据不变 → 指纹不变 → 摘要缓存命中(不重复调 LLM);新版本/新提交 → 指纹变 → 自动重建。
 */
export function releaseFingerprint(snapshot: RepoSnapshot): string {
	const tags = snapshot.releases.slice(0, 3).map((release) => release.tag).sort();
	const commits = snapshot.commits.slice(0, 8).map((commit) => commit.message.trim()).sort();
	const payload = tags.join('|') + '\u0000' + commits.join('|');
	return fnv1a(payload).toString(16);
}

function fnv1a(input: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i += 1) {
		hash ^= input.charCodeAt(i);
		hash = (hash * 0x01000193) >>> 0;
	}
	return hash >>> 0;
}
