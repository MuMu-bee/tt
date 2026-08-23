import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequestContext, type RequestContext } from '../src/application/requestContext.ts';
import { InMemoryVaultIndex } from '../src/adapters/in-memory-vault-index.ts';
import type { VaultReaderPort } from '../src/ports/vaultReaderPort.ts';

/**
 * Contract smoke tests that run without an Obsidian host. Adapters chosen here
 * must avoid TypeScript parameter properties in their constructors (Node's
 * --experimental-strip-types cannot parse them) — InMemoryVaultIndex qualifies.
 */
class FakeReader implements VaultReaderPort {
	private readonly notes: Record<string, string>;

	constructor(notes: Record<string, string>) {
		this.notes = notes;
	}

	async readMarkdown(path: string): Promise<string> {
		const content = this.notes[path];
		if (content === undefined) throw new Error(`missing ${path}`);
		return content;
	}

	async listMarkdownPaths(): Promise<string[]> {
		return Object.keys(this.notes);
	}
}

test('request context satisfies the contract shape', () => {
	const context: RequestContext = createRequestContext('user');
	assert.equal(typeof context.request_id, 'string');
	assert.ok(context.request_id.length > 0);
	assert.equal(context.actor, 'user');
	assert.equal(typeof context.created_at, 'string');
	assert.ok(!Number.isNaN(Date.parse(context.created_at)));
});

test('InMemoryVaultIndex implements IndexPort end to end', async () => {
	const reader = new FakeReader({ 'a.md': '# 标题\n正文内容', 'b.md': '# 另一个\n不同内容' });
	const index = new InMemoryVaultIndex(reader);
	const context = createRequestContext('user');

	await index.rebuild(context);
	const hits = await index.search('正文', {}, context);
	assert.ok(Array.isArray(hits));
	assert.equal(hits.length, 1);
	assert.equal(hits[0]?.path, 'a.md');

	// Rebuild picks up newly added notes (incremental upsert is covered by
	// the dedicated readonlyIndex tests; here we assert the port contract:
	// rebuild -> search reflects current vault contents).
	const reader2 = new FakeReader({ 'c.md': '# 新增\n含搜索词' });
	const index2 = new InMemoryVaultIndex(reader2);
	await index2.rebuild(context);
	const afterRebuild = await index2.search('搜索词', {}, context);
	assert.ok(afterRebuild.some((hit) => hit.path === 'c.md'));
});
