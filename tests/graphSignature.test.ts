import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphSignature, deterministicInitialPositions } from '../src/utils/graphLayout.ts';

const nodes = [
	{ id: 'a', type: 'wiki', degree: 3 },
	{ id: 'b', type: 'raw', degree: 1 },
];
const edges = [{ source: 'a', target: 'b' }];

test('graphSignature 顺序无关(节点/边反序一致)', () => {
	const reversed = graphSignature([...nodes].reverse(), [{ source: 'b', target: 'a' }]);
	assert.equal(graphSignature(nodes, edges), reversed);
});

test('graphSignature 随结构变化而变', () => {
	assert.notEqual(graphSignature(nodes, edges), graphSignature(nodes, []));
	assert.notEqual(graphSignature(nodes, edges), graphSignature([nodes[0]!], edges));
});

test('deterministicInitialPositions 确定性(同种子同结果,无随机)', () => {
	assert.deepEqual(
		deterministicInitialPositions(nodes, 800, 500, 0),
		deterministicInitialPositions(nodes, 800, 500, 0),
	);
});

test('deterministicInitialPositions 不同种子产生不同姿态', () => {
	const a = deterministicInitialPositions(nodes, 800, 500, 0);
	const b = deterministicInitialPositions(nodes, 800, 500, 1);
	assert.notEqual(a.get('a')!.x, b.get('a')!.x);
});
