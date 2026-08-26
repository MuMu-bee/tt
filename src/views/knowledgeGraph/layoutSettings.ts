/**
 * Layout presets for the knowledge graph, parameterized after Juggl's
 * cola layout and Obsidian's continuously-running force model.
 *
 * Three distinct layouts:
 * - initialColaLayout: first paint, fit once, animates to avoid blocking.
 * - interactiveColaLayout: restarted after drags — keeps current positions
 *   (no randomize), never refits (so the viewport does not jump), and runs
 *   `infinite: true` so the force simulation keeps responding while the
 *   user drags nodes (Obsidian-style live graph).
 *
 * The cytoscape typings only declare the base layout contract, so cola's
 * extended options are typed loosely; the runtime accepts them as-is.
 */

export interface GraphLayoutOptions {
	name: string;
	[key: string]: unknown;
}

const COLA_BASE: GraphLayoutOptions = {
	name: 'cola',
	animate: true,
	refresh: 4,
	maxSimulationTime: 3000,
	ungrabifyWhileSimulating: false,
	nodeDimensionsIncludeLabels: true,
	avoidOverlap: true,
	handleDisconnected: true,
	convergenceThreshold: 0.01,
	nodeSpacing: 14,
};

/** First paint: fit once so the whole graph is visible, positions randomize
 * for a clean spread, animation runs async so it never blocks the UI. */
export function initialColaLayout(): GraphLayoutOptions {
	return {
		...COLA_BASE,
		fit: true,
		padding: 40,
		randomize: true,
	};
}

/** Interactive layout: keeps the current node positions (no re-randomize),
 * never refits the viewport (so dragging never jumps back to a full-graph
 * zoom-out), and keeps the simulation running (`infinite`) so dragging one
 * node pulls its neighbors — the live-graph feel users expect. */
export function interactiveColaLayout(): GraphLayoutOptions {
	return {
		...COLA_BASE,
		fit: false,
		randomize: false,
		infinite: true,
	};
}

/** Circular fallback used when a graph is too large for a live simulation. */
export function concentricLayout(): GraphLayoutOptions {
	return {
		name: 'concentric',
		animate: true,
		animationDuration: 500,
		fit: false,
		padding: 30,
		nodeDimensionsIncludeLabels: true,
		spacingFactor: 0.6,
	};
}
