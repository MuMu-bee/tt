/**
 * Knowledge graph data contracts shared by the index, the lifecycle service
 * and the graph view. Centralizing them here avoids the duplicated inline
 * type shapes that previously drifted between adapters and views.
 */

export type GraphNodeType = 'wiki' | 'raw' | 'inbox' | 'note' | 'stub';

export interface GraphNode {
	id: string;
	title: string;
	type: GraphNodeType;
	degree: number;
	/** True for links that resolve to no existing note (kept as a dashed stub node). */
	isStub?: boolean;
}

export interface GraphEdge {
	source: string;
	target: string;
	/** Optional paragraph context around the link that produced this edge. */
	context?: string;
	/** True when the target is a stub node (unresolved link). */
	isStub?: boolean;
}

export interface GraphStats {
	nodeCount: number;
	edgeCount: number;
	isolatedCount: number;
	stubCount: number;
}

export interface GraphData {
	nodes: GraphNode[];
	edges: GraphEdge[];
	stats: GraphStats;
}
