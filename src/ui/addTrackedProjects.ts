import { Notice } from 'obsidian';
import type AgentDashboardPlugin from '../main';
import { parseRepoInput, sameRepo } from '../application/githubTracker';

export interface AddTrackedProjectsOutput {
	/** 成功加入并保留的仓库。 */
	added: string[];
	/** 已在列表中（重复）而跳过的仓库。 */
	already: string[];
	/** 格式无法解析而跳过的原始输入行。 */
	invalid: string[];
	/** 加入后主动拉取发现仓库不存在（404）而自动移除的仓库。 */
	removed: string[];
	/** 加入但首次拉取失败（限流/网络/Token 等）仍保留的仓库。 */
	keptFailed: string[];
}

/**
 * 统一的「添加项目」入口（设置页与项目管理弹窗共用）。
 *
 * 输入支持多行，每行一个仓库：
 * - GitHub 完整地址（https://github.com/所有者/仓库名，可带 www.、.git、查询串、深层路径）
 * - 简写 所有者/仓库名
 * - 可选显示名：「名称 | 地址」（显示名用于卡片标题与搜索，不填则回退到仓库名）
 *
 * 流程：解析 → 去重 → 加入设置 → 保存 → 主动拉取校验（404 自动移除，其余失败保留并提示）→ 刷新界面。
 */
export async function addTrackedProjects(
	plugin: AgentDashboardPlugin,
	input: string,
	rerender: () => void,
): Promise<AddTrackedProjectsOutput> {
	const settings = plugin.settings.projectTracker;
	const projects = settings.projects;
	const output: AddTrackedProjectsOutput = { added: [], already: [], invalid: [], removed: [], keptFailed: [] };

	const lines = input.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line.length > 0);
	if (lines.length === 0) {
		new Notice('请填写 GitHub 仓库地址，如 https://github.com/所有者/仓库名');
		return output;
	}

	for (const line of lines) {
		// 可选「名称 | 地址」：有竖线且右侧可解析时，左侧作为显示名。
		const parts = line.split('|').map((part) => part.trim());
		let rawValue = line;
		let displayName = '';
		if (parts.length === 2 && (parts[1] ?? '').length > 0) {
			rawValue = parts[1] ?? '';
			displayName = parts[0] ?? '';
		}

		let ref: ReturnType<typeof parseRepoInput>;
		try {
			ref = parseRepoInput(rawValue);
		} catch {
			output.invalid.push(line);
			continue;
		}
		const repo = `${ref.owner}/${ref.repo}`;
		const exists = projects.some((project) => sameRepo(project.repo, repo))
			|| output.added.some((addedRepo) => sameRepo(addedRepo, repo));
		if (exists) {
			output.already.push(repo);
			continue;
		}
		projects.push({
			repo,
			...(displayName ? { name: displayName } : {}),
			groupId: settings.groups[0]?.id ?? 'p1',
			enabled: true,
			series: '',
			token: '',
			useGlobalToken: true,
		});
		output.added.push(repo);
	}

	if (output.added.length > 0) {
		await plugin.saveSettings();
		rerender();

		// 验证后添加：主动拉取一次。404（仓库不存在）自动移除并提示；
		// 限流/网络等暂时性失败保留项目，提示可检查 Token 或稍后重试。
		for (const repo of output.added) {
			const snapshot = await plugin.projectTrackerService.refresh(repo, true);
			if (snapshot.error?.includes('找不到仓库')) {
				const index = projects.findIndex((project) => sameRepo(project.repo, repo));
				if (index >= 0) {
					projects.splice(index, 1);
					output.removed.push(repo);
				}
			} else if (snapshot.error) {
				output.keptFailed.push(repo);
			}
		}
		if (output.removed.length > 0) {
			await plugin.saveSettings();
			rerender();
		}
	}

	// 提示：单行快速添加给详细结果，批量添加给汇总。
	if (lines.length === 1) {
		if (output.removed.length > 0) {
			new Notice(`仓库不存在，已自动移除：${output.removed[0]}`);
		} else if (output.keptFailed.length > 0) {
			new Notice(`已添加 ${output.keptFailed[0]}，但拉取失败：可检查 Token 或稍后重试`);
		} else if (output.added.length > 0) {
			new Notice(`已添加 ${output.added[0]}`);
		} else if (output.already.length > 0) {
			new Notice('这个仓库已经在列表里了');
		} else if (output.invalid.length > 0) {
			new Notice('仓库格式不正确，请检查后重试');
		}
	} else {
		const messages: string[] = [];
		if (output.added.length > 0) messages.push(`已添加 ${output.added.length} 个`);
		if (output.already.length > 0) messages.push(`${output.already.length} 个已在列表`);
		if (output.invalid.length > 0) messages.push(`${output.invalid.length} 行格式不正确`);
		if (output.removed.length > 0) messages.push(`${output.removed.length} 个仓库不存在，已移除`);
		if (output.keptFailed.length > 0) messages.push(`${output.keptFailed.length} 个拉取失败`);
		new Notice(messages.join('；') || '没有可添加的项目');
	}

	return output;
}
