import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildDirectoryIndex,
	groupDocsByTopDir,
	sortByUpdatedAtDesc,
	summarizeVaultDocument,
} from '../src/services/vaultBrowse.ts';

const docs = [
	summarizeVaultDocument('10-projects/a.md', '# 项目 A\n\nbody', '2026-08-19T10:00:00Z'),
	summarizeVaultDocument('10-projects/子目录/b.md', '# 项目 B\n\nbody', '2026-08-18T10:00:00Z'),
	summarizeVaultDocument('80-insights/c.md', '---\ntype: decision\nstatus: active\n---\n# 决策 C\n\nbody', '2026-08-17T10:00:00Z'),
];

test('summarizeVaultDocument extracts type/status/tags from frontmatter', () => {
	assert.equal(docs[2]?.type, 'decision');
	assert.equal(docs[2]?.status, 'active');
});

test('groupDocsByTopDir groups by top-level directory and sorts by count', () => {
	const groups = groupDocsByTopDir(docs);
	assert.equal(groups.length, 2);
	assert.equal(groups[0]?.key, '10-projects');
	assert.equal(groups[0]?.count, 2);
	assert.equal(groups[1]?.key, '80-insights');
});

test('buildDirectoryIndex computes direct/total counts and child dirs', () => {
	const index = buildDirectoryIndex(docs);
	const root = index.get('');
	assert.ok(root);
	assert.equal(root.directFileCount, 0);
	assert.equal(root.totalFileCount, 3);
	assert.deepEqual(root.childDirs, ['10-projects', '80-insights']);

	const projects = index.get('10-projects');
	assert.ok(projects);
	assert.equal(projects.directFileCount, 1);
	assert.equal(projects.totalFileCount, 2);
	assert.deepEqual(projects.childDirs, ['10-projects/子目录']);
});

test('sortByUpdatedAtDesc puts newest first and missing time last', () => {
	const sorted = sortByUpdatedAtDesc(docs);
	assert.equal(sorted[0]?.path, '10-projects/a.md');
	assert.equal(sorted[2]?.path, '80-insights/c.md');
});
