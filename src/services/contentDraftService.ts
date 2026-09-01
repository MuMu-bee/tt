import { normalizePath } from 'obsidian';
import type { ModelPort } from '../ports/modelPort';
import type { RequestContext } from '../application/requestContext';
import type { WorkbenchWriteService } from './workbenchWriteService';
import { WORKBENCH_DIRS } from '../data/dashboardTypes';
import { buildContentDraftPrompt, type ContentDraftRequest } from '../application/contentDraftPrompt';
export type { ContentSource, ContentDraftRequest } from '../application/contentDraftPrompt';

/** 内容中心：选中源文档 + 配置主题，调用模型生成草稿，确认后走受控写入保存。 */

export interface ContentDraftResult {
	draft: string;
	error?: string;
}


export class ContentDraftService {
	constructor(
		private readonly model: ModelPort,
		private readonly workbenchWrite: WorkbenchWriteService,
	) {}

	async generateDraft(request: ContentDraftRequest, context: RequestContext): Promise<ContentDraftResult> {
		if (request.sources.length === 0) {
			return { draft: '', error: '请先选择至少一份源文档。' };
		}
		if (!request.title.trim()) {
			return { draft: '', error: '请填写本次输出的主题。' };
		}
		try {
			const draft = await this.model.generate(buildContentDraftPrompt(request), context);
			return { draft };
		} catch (error) {
			return { draft: '', error: error instanceof Error ? error.message : '草稿生成失败' };
		}
	}

	/** 保存草稿到 Reports/，写入走 WorkbenchWriteService（不直接触碰 Vault）。 */
	async saveDraft(fileName: string, content: string, context: RequestContext): Promise<string> {
		const path = normalizePath(WORKBENCH_DIRS.reports + '/' + fileName);
		const result = await this.workbenchWrite.writeGenerated({
			path,
			content: content.endsWith('\n') ? content : content + '\n',
			kind: 'report',
			context,
		});
		if (result.status === 'failed') {
			throw new Error(result.error_code ?? '草稿写入失败');
		}
		return result.path;
	}
}
