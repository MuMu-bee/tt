/** 内容中心：源文档与草稿请求契约 + 纯提示词构建（不依赖 obsidian，便于测试）。 */
export interface ContentSource {
	path: string;
	title: string;
	content: string;
}

export interface ContentDraftRequest {
	title: string;
	audience: string;
	brief: string;
	includeCards: boolean;
	sources: ContentSource[];
}

/** 纯函数：把源文档和配置拼成模型提示词。 */
export function buildContentDraftPrompt(request: ContentDraftRequest): string {
	const sourceBlocks = request.sources
		.map((source, index) => {
			const body = source.content.length > 4000 ? source.content.slice(0, 4000) + '\n\n…（原文过长，已截断）' : source.content;
			return '### 来源 ' + (index + 1) + '：' + source.title + '\n路径：' + source.path + '\n\n' + body;
		})
		.join('\n\n---\n\n');
	const lines: string[] = [];
	lines.push('你是墨忆台的内容生成助手。请根据下面提供的源文档，生成一篇中文 Markdown 草稿。');
	lines.push('');
	lines.push('## 本次任务');
	lines.push('- 主题：' + (request.title.trim() || '（未指定）'));
	lines.push('- 目标读者：' + (request.audience.trim() || '未指定'));
	if (request.brief.trim()) lines.push('- 补充要求：' + request.brief.trim());
	lines.push('- 输出结构：' + (request.includeCards ? '生成 6-9 页卡片结构，每页含目的、文案与可视化建议' : '普通长文，不需要卡片结构'));
	lines.push('');
	lines.push('要求：忠于源文档事实，不编造数字或结论；语气克制；引用来源时标注路径。');
	lines.push('');
	lines.push('## 源文档');
	lines.push(sourceBlocks);
	lines.push('');
	lines.push('## 输出');
	return lines.join('\n');
}
