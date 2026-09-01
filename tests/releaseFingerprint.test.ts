import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releaseFingerprint } from '../src/utils/releaseFingerprint.ts';
import type { RepoSnapshot } from '../src/data/dashboardTypes.ts';

function makeSnapshot(releases: Array<{ tag: string }>, commitMessages: string[]): RepoSnapshot {
	return {
		fullName: 'owner/repo',
		stars: 1,
		description: '',
		updatedAt: '',
		releases,
		commits: commitMessages.map((message, i) => ({ sha: 's' + i, message, date: '', url: '' })),
		issues: [],
		fetchedAt: '',
	} as unknown as RepoSnapshot;
}

test('releaseFingerprint 稳定:同数据同指纹', () => {
	const a = makeSnapshot([{ tag: 'v1.0' }], ['fix(ui) button']);
	assert.equal(releaseFingerprint(a), releaseFingerprint(makeSnapshot([{ tag: 'v1.0' }], ['fix(ui) button'])));
});

test('releaseFingerprint 与版本/提交顺序无关', () => {
	const a = makeSnapshot([{ tag: 'v2.0' }, { tag: 'v1.0' }], ['c', 'b']);
	const b = makeSnapshot([{ tag: 'v1.0' }, { tag: 'v2.0' }], ['b', 'c']);
	assert.equal(releaseFingerprint(a), releaseFingerprint(b));
});

test('releaseFingerprint 随 commit message 变化而变', () => {
	const a = makeSnapshot([{ tag: 'v1.0' }], ['fix: x']);
	const b = makeSnapshot([{ tag: 'v1.0' }], ['feat: y']);
	assert.notEqual(releaseFingerprint(a), releaseFingerprint(b));
});

test('releaseFingerprint 随版本 tag 变化而变', () => {
	const a = makeSnapshot([{ tag: 'v1.0' }], ['c']);
	const b = makeSnapshot([{ tag: 'v1.1' }], ['c']);
	assert.notEqual(releaseFingerprint(a), releaseFingerprint(b));
});
