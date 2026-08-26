import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestContext } from '../src/application/requestContext.ts';
import { InMemoryVaultIndex } from '../src/adapters/in-memory-vault-index.ts';
import type { VaultReaderPort } from '../src/ports/vaultReaderPort.ts';

class MemoryReader implements VaultReaderPort {
	public files: Record<string, string>;
	constructor(files: Record<string, string>) { this.files = files; }
	async readMarkdown(path: string): Promise<string> { return this.files[path] ?? ''; }
	async listMarkdownPaths(): Promise<string[]> { return Object.keys(this.files); }
}

const context = createRequestContext();

test('getGraphData keeps unresolved links as stub nodes instead of dropping edges', async () => {
	const reader = new MemoryReader({
		'wiki/a.md': '# A\n\nLinks to [[B]] and [[Missing Page]].',
		'wiki/b.md': '# B\n\nBack to [[A]].',
	});
	const index = new InMemoryVaultIndex(reader);
	await index.rebuild(context);

	const graph = index.getGraphData();
	// A, B plus the stub for Missing Page.
	assert.equal(graph.nodes.length, 3);
	const stub = graph.nodes.find((n) => n.type === 'stub');
	assert.ok(stub, 'expected a stub node for the unresolved link');
	assert.equal(stub?.title, 'Missing Page');
	assert.ok(stub?.isStub);
	assert.equal(graph.stats.stubCount, 1);
	// The unresolved edge is preserved, pointing at the stub.
	assert.ok(graph.edges.some((e) => e.target === stub?.id && e.isStub));
	// The resolved A<->B edge exists and is not marked as stub.
	const ab = graph.edges.find((e) => e.source === 'wiki/a.md' && e.target === 'wiki/b.md');
	assert.ok(ab);
	assert.notEqual(ab?.isStub, true);
});

test('getGraphData attaches paragraph context to edges', async () => {
	const reader = new MemoryReader({
		'a.md': '# A\n\nFirst paragraph about [[B]].\n\nAnother paragraph.',
		'b.md': '# B\n\nContent.',
	});
	const index = new InMemoryVaultIndex(reader);
	await index.rebuild(context);

	const graph = index.getGraphData();
	const edge = graph.edges.find((e) => e.source === 'a.md' && e.target === 'b.md');
	assert.ok(edge);
	assert.ok(edge?.context?.includes('First paragraph about'));
	assert.ok(!edge?.context?.includes('Another paragraph'));
});

test('getGraphData computes degree and isolated counts including stubs', async () => {
	const reader = new MemoryReader({
		'a.md': '# A\n\nLink to [[b]] and [[b]] twice plus [[ghost]].',
		'b.md': '# B\n\nNo links out.',
		'c.md': '# C\n\nFully isolated.',
	});
	const index = new InMemoryVaultIndex(reader);
	await index.rebuild(context);

	const graph = index.getGraphData();
	const a = graph.nodes.find((n) => n.id === 'a.md');
	const b = graph.nodes.find((n) => n.id === 'b.md');
	assert.equal(a?.degree, 2, 'A links to B (deduped) and the ghost stub');
	assert.equal(b?.degree, 1, 'B receives one edge from A');
	// Stub nodes count toward nodeCount and stubCount.
	assert.equal(graph.stats.stubCount, 1);
	// c is isolated (degree 0).
	const c = graph.nodes.find((n) => n.id === 'c.md');
	assert.equal(c?.degree, 0);
	assert.equal(graph.stats.isolatedCount, 1);
});
