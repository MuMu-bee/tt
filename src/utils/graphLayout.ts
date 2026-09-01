export interface LayoutNode {
	id: string;
	type: string;
	degree: number;
}

export interface LayoutEdge {
	source: string;
	target: string;
}

export interface LayoutPosition {
	x: number;
	y: number;
	vx: number;
	vy: number;
	r: number;
}

/** 图谱布局签名:节点/边集合的确定性指纹,数据变化才变(顺序无关)。 */
export function graphSignature(nodes: LayoutNode[], edges: LayoutEdge[]): string {
	const ns = nodes.map((n) => n.id + '|' + n.type + '|' + n.degree).sort();
	const es = edges.map((e) => (e.source < e.target ? e.source + '>' + e.target : e.target + '>' + e.source)).sort();
	return ns.join(';') + '\u0000' + es.join(';');
}

/** 确定性初始布局:按类型分组环形摆放,组内按度数降序(中心感),无随机。seedOffset 用于「重排」产生新姿态。 */
export function deterministicInitialPositions(
	nodes: LayoutNode[],
	width: number,
	height: number,
	seedOffset = 0,
): Map<string, LayoutPosition> {
	const cx = width / 2;
	const cy = height / 2;
	const radius = Math.min(width, height) * 0.36;
	const groups = new Map<string, LayoutNode[]>();
	nodes.forEach((node) => {
		const list = groups.get(node.type) ?? [];
		list.push(node);
		groups.set(node.type, list);
	});
	const result = new Map<string, LayoutPosition>();
	const types = [...groups.keys()].sort();
	types.forEach((type, typeIndex) => {
		const list = groups.get(type) ?? [];
		list.sort((a, b) => b.degree - a.degree);
		const ringRadius = radius * (0.4 + 0.35 * (types.length > 1 ? typeIndex / (types.length - 1) : 0));
		list.forEach((node, i) => {
			const angle = (i / Math.max(1, list.length)) * Math.PI * 2 + seedOffset;
			result.set(node.id, {
				x: cx + Math.cos(angle) * ringRadius,
				y: cy + Math.sin(angle) * ringRadius,
				vx: 0,
				vy: 0,
				r: Math.max(5, Math.min(16, 6 + Math.sqrt(node.degree) * 2)),
			});
		});
	});
	return result;
}
