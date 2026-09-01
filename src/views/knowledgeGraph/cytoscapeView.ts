import cytoscape, { Core, ElementDefinition, NodeSingular } from 'cytoscape';
import cola from 'cytoscape-cola';
import type { GraphData } from '../../application/graphTypes';
import { GRAPH_STYLESHEET } from './stylesheet';
import { interactiveColaLayout, initialColaLayout, concentricLayout } from './layoutSettings';

cola(cytoscape);

export interface KnowledgeGraphDeps {
	openPath: (path: string) => Promise<void>;
	setFeedback: (message: string) => void;
	registerDomEvent: (el: HTMLElement, type: string, callback: (event: Event) => void) => void;
	onRefresh: (refresh: () => void) => void;
	onNodeCountChange: (counts: { nodeCount: number; edgeCount: number; stubCount: number }) => void;
	/** Called when the viewport zoom changes (zoom bar label). */
	onZoomChange?: (percent: number) => void;
}

export interface KnowledgeGraphController {
	/** Rebuilds the graph from fresh data (used by the refresh flow). */
	setData(data: GraphData): void;
	/** Applies a type-based lens filter. Pass null/'all' to clear. */
	filterByType(type: string | null): void;
	/** Focuses nodes matching the query text; clears when empty. */
	search(query: string): void;
	/** Fits the viewport to all visible nodes. */
	fit(): void;
	/** Zooms by a relative amount (e.g. +0.1 / -0.1). */
	zoomBy(delta: number): void;
	/** Releases all Cytoscape resources. */
	dispose(): void;
}

const CLASS_FOCUSED = 'focused';
const CLASS_DIMMED = 'dimmed';

export interface KnowledgeGraphOptions {
	/** Preview mode: no labels, no interaction, static thumbnail. */
	preview?: boolean;
}

/**
 * Cytoscape-backed knowledge graph view. Replaces the previous hand-written
 * canvas renderer and adds zoom/pan, dblclick focus, hover focus, search
 * focus and type lens filtering.
 */
export function createKnowledgeGraph(
	container: HTMLElement,
	deps: KnowledgeGraphDeps,
	options: KnowledgeGraphOptions = {},
): KnowledgeGraphController {
	const isPreview = options.preview === true;
	const cy: Core = cytoscape({
		container,
		style: isPreview
			? [
				...GRAPH_STYLESHEET,
				{ selector: 'node', style: { 'label': '', 'text-opacity': 0 } },
				{ selector: 'edge', style: { 'opacity': 0.5, 'width': 0.8 } },
			]
			: GRAPH_STYLESHEET,
		minZoom: 0.1,
		maxZoom: 4,
		wheelSensitivity: 0.7,
		userZoomingEnabled: !isPreview,
		userPanningEnabled: !isPreview,
		boxSelectionEnabled: !isPreview,
	});

	/* ---------- data ---------- */

	const elementsFrom = (data: GraphData): ElementDefinition[] => {
		const nodes: ElementDefinition[] = data.nodes.map((n) => ({
			data: { id: n.id, title: n.title, type: n.type, degree: n.degree },
			classes: n.type === 'stub' ? 'stub-node' : '',
		}));
		const edges: ElementDefinition[] = data.edges.map((e) => ({
			data: {
				id: `e:${e.source}->${e.target}`,
				source: e.source,
				target: e.target,
				...(e.isStub ? { isStub: 'true' } : {}),
			},
		}));
		return [...nodes, ...edges];
	};

	const setData = (data: GraphData): void => {
		cy.elements().remove();
		cy.add(elementsFrom(data));
		/* Preview thumbnails use the fast concentric layout and never animate. */
		if (isPreview) {
			cy.layout(concentricLayout()).run();
		} else {
			cy.layout(initialColaLayout()).run();
		}
		reportCounts();
	};

	/* ---------- stats ---------- */

	const counts = (): { nodeCount: number; edgeCount: number; stubCount: number } => {
		const stubCount = cy.nodes('[type = "stub"]').length;
		return { nodeCount: cy.nodes().length, edgeCount: cy.edges().length, stubCount };
	};

	const reportCounts = (): void => {
		deps.onNodeCountChange(counts());
	};

	/* ---------- focus helpers ---------- */

	const focusNeighborhood = (node: NodeSingular): void => {
		clearDimmed();
		node.addClass(CLASS_FOCUSED);
		cy.nodes().difference(node.closedNeighborhood()).addClass(CLASS_DIMMED);
		cy.edges().difference(node.connectedEdges()).addClass(CLASS_DIMMED);
	};

	const clearDimmed = (): void => {
		cy.nodes().removeClass([CLASS_DIMMED, CLASS_FOCUSED]);
		cy.edges().removeClass(CLASS_DIMMED);
	};

	/* Hover debounce: only focus after the pointer has been still on a node for
	 * a beat, and clear with a delay so moving between adjacent nodes does not
	 * strobe the whole graph (borrowed from Juggl's hoverTimeout pattern). */
	let hoverTimer: number | null = null;
	let unhoverTimer: number | null = null;

	const scheduleFocus = (node: NodeSingular): void => {
		if (unhoverTimer !== null) {
			window.clearTimeout(unhoverTimer);
			unhoverTimer = null;
		}
		if (hoverTimer !== null) window.clearTimeout(hoverTimer);
		hoverTimer = window.setTimeout(() => {
			hoverTimer = null;
			focusNeighborhood(node);
		}, 60);
	};

	const scheduleClear = (): void => {
		if (hoverTimer !== null) {
			window.clearTimeout(hoverTimer);
			hoverTimer = null;
		}
		if (unhoverTimer !== null) window.clearTimeout(unhoverTimer);
		unhoverTimer = window.setTimeout(() => {
			unhoverTimer = null;
			clearDimmed();
		}, 220);
	};

	/* ---------- interactions ---------- */

	/* Preview mode: static thumbnail, no interactions. */
	if (!isPreview) {
		/* Single click opens the note; stub nodes have no file and only show feedback. */
		cy.on('tap', 'node', (evt) => {
			const node = evt.target as NodeSingular;
			if (node.data('type') === 'stub') {
				deps.setFeedback(`「${node.data('title')}」是尚未创建的链接目标（虚线节点）。`);
				return;
			}
			void deps.openPath(node.id());
		});

		/* Double-click focuses the neighborhood; clicking the empty canvas clears. */
		cy.on('dbltap', 'node', (evt) => {
			evt.originalEvent?.preventDefault?.();
			scheduleClear();
			focusNeighborhood(evt.target as NodeSingular);
		});

		cy.on('tap', (evt) => {
			if (evt.target === cy) scheduleClear();
		});

		cy.on('mouseover', 'node', (evt) => {
			scheduleFocus(evt.target as NodeSingular);
		});
		cy.on('mouseout', 'node', () => {
			scheduleClear();
		});

		/* Drag: the interactive layout runs `infinite: true`, so the force
		 * simulation keeps running while a node is dragged — cola itself pins the
		 * grabbed node and lets its neighbors respond (Obsidian-style live graph).
		 * We must NOT call cy.stop() here or the simulation dies. After release we
		 * restart the interactive layout, which keeps current positions and never
		 * refits, so the viewport does not jump back to a full-graph zoom-out. */
		cy.on('grab', () => {
			if (hoverTimer !== null) { window.clearTimeout(hoverTimer); hoverTimer = null; }
			if (unhoverTimer !== null) { window.clearTimeout(unhoverTimer); unhoverTimer = null; }
			clearDimmed();
		});
		cy.on('dragfree', 'node', () => {
			cy.layout(interactiveColaLayout()).run();
		});
	}

	/* ---------- filtering & search ---------- */

	const filterByType = (type: string | null): void => {
		cy.nodes().removeClass('filtered-out');
		cy.edges().removeClass('filtered-out');
		if (type && type !== 'all') {
			let visibleNodes: ReturnType<Core['nodes']>;
			if (type === 'connected') {
				/* 活跃：至少有一条连接的节点 */
				visibleNodes = cy.nodes().filter((n) => n.degree() > 0);
			} else if (type === 'isolated') {
				/* 孤立：没有任何连接的节点 */
				visibleNodes = cy.nodes().filter((n) => n.degree() === 0);
			} else {
				visibleNodes = cy.nodes().filter((n) => (n.data('type') as string) === type);
			}
			cy.nodes().difference(visibleNodes).addClass('filtered-out');
			/* Hide edges whose endpoints are both filtered out. */
			cy.edges().forEach((e) => {
				const src = e.source();
				const tgt = e.target();
				if (src.hasClass('filtered-out') && tgt.hasClass('filtered-out')) {
					e.addClass('filtered-out');
				}
			});
		}
		reportCounts();
	};

	const search = (query: string): void => {
		const q = query.trim().toLocaleLowerCase();
		if (!q) {
			clearDimmed();
			return;
		}
		const match = cy.nodes().toArray().find((n) =>
			String(n.data('title')).toLocaleLowerCase().includes(q)
			|| String(n.id()).toLocaleLowerCase().includes(q),
		);
		if (match) {
			focusNeighborhood(match);
			cy.animate({ fit: { eles: match.closedNeighborhood(), padding: 60 }, duration: 250 });
		}
	};

	const fit = (): void => {
		cy.fit(cy.elements(':visible'), 50);
	};

	const zoomBy = (delta: number): void => {
		const next = Math.max(0.1, Math.min(4, cy.zoom() + delta));
		cy.zoom({ level: next, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
	};

	/* Zoom label: report viewport zoom percent on every zoom change. */
	const reportZoom = (): void => {
		deps.onZoomChange?.(Math.round(cy.zoom() * 100));
	};
	cy.on('zoom', reportZoom);

	/* ---------- lifecycle ---------- */

	const handleResize = (): void => {
		cy.resize();
	};
	deps.registerDomEvent(container, 'resize', handleResize);
	window.addEventListener('resize', handleResize);

	deps.onRefresh(() => {
		cy.resize();
	});

	const dispose = (): void => {
		if (hoverTimer !== null) { window.clearTimeout(hoverTimer); hoverTimer = null; }
		if (unhoverTimer !== null) { window.clearTimeout(unhoverTimer); unhoverTimer = null; }
		window.removeEventListener('resize', handleResize);
		cy.destroy();
	};

	return { setData, filterByType, search, fit, zoomBy, dispose };
}
