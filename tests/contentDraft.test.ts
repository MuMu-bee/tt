import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContentDraftPrompt } from '../src/application/contentDraftPrompt.ts';

test('buildContentDraftPrompt includes title, audience, brief, cards and sources', () => {
	const prompt = buildContentDraftPrompt({
		title: '测试主题',
		audience: '开发者',
		brief: '语气克制',
		includeCards: true,
		sources: [
			{ path: '10-projects/a.md', title: '来源A', content: '这是源文档内容。' },
		],
	});
	assert.ok(prompt.includes('测试主题'));
	assert.ok(prompt.includes('开发者'));
	assert.ok(prompt.includes('语气克制'));
	assert.ok(prompt.includes('卡片结构'));
	assert.ok(prompt.includes('来源A'));
	assert.ok(prompt.includes('10-projects/a.md'));
	assert.ok(prompt.includes('这是源文档内容。'));
});

test('buildContentDraftPrompt truncates long source bodies', () => {
	const longBody = '字'.repeat(5000);
	const prompt = buildContentDraftPrompt({
		title: 't',
		audience: '',
		brief: '',
		includeCards: false,
		sources: [{ path: 'x.md', title: 'x', content: longBody }],
	});
	assert.ok(prompt.includes('已截断'));
	assert.ok(prompt.length < longBody.length + 200);
});
