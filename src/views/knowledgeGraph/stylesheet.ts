import type { StylesheetStyle } from 'cytoscape';

/**
 * Apple-inspired light theme stylesheet for the knowledge graph.
 * Palette follows the project's design spec (AGENTS.md): warm gray canvas
 * #F5F2ED, white surfaces, low-saturation green #7BA688, warm orange #D4A574.
 * No neon colors, no purple gradients, no pure black.
 */

const COLORS = {
	green: '#7BA688',
	greenDark: '#5F8B6E',
	greenSoft: '#E7F0E9',
	orange: '#D4A574',
	orangeDark: '#B7824E',
	orangeSoft: '#F7EDDF',
	ink: '#242321',
	muted: '#888580',
	faint: '#AFA9A1',
	line: '#E7E2DC',
	white: '#FFFFFF',
	stub: '#C9C3BA',
};

/** Node size scaled by degree, mirroring Juggl's mapData approach.
 * Data layer clamps degree to 100 so mapData never extrapolates past max. */
const nodeSize = (min: number, max: number): string =>
	`mapData(degree, 0, 100, ${min}, ${max})`;

export const GRAPH_STYLESHEET: StylesheetStyle[] = [
	{
		selector: 'node',
		style: {
			'background-color': COLORS.green,
			'border-width': 0,
			'text-valign': 'bottom',
			'text-halign': 'center',
			'text-margin-y': 4,
			'color': COLORS.muted,
			'font-size': '10px',
			'font-family': '"PingFang SC", "Noto Sans SC", ui-sans-serif, sans-serif',
			'text-wrap': 'wrap',
			'text-max-width': '90px',
			'min-zoomed-font-size': '8px',
			'width': nodeSize(8, 22),
			'height': nodeSize(8, 22),
			/* spring 感过渡：Cytoscape 原生 spring easing（Apple 流体原则） */
			'transition-property': 'width, height, opacity, background-color, border-width',
			'transition-duration': 180,
			'transition-timing-function': 'spring',
		},
	},
	{
		selector: 'node[label]',
		style: { 'label': 'data(title)' },
	},
	{
		selector: 'node[type = "wiki"]',
		style: { 'background-color': COLORS.green },
	},
	{
		selector: 'node[type = "raw"]',
		style: { 'background-color': COLORS.orange },
	},
	{
		selector: 'node[type = "inbox"]',
		style: { 'background-color': COLORS.orangeDark },
	},
	{
		selector: 'node[type = "note"]',
		style: { 'background-color': COLORS.muted },
	},
	{
		/* Unresolved links are shown as dashed gray stubs, never dropped. */
		selector: 'node[type = "stub"]',
		style: {
			'background-color': COLORS.stub,
			'border-width': 1,
			'border-style': 'dashed',
			'border-color': COLORS.faint,
			'background-opacity': 0.35,
			'text-opacity': 0.6,
		},
	},
	{
		selector: 'node:selected',
		style: {
			'background-color': COLORS.greenDark,
			'border-width': 2,
			'border-color': COLORS.white,
			'overlay-opacity': 0,
		},
	},
	{
		selector: 'node.hovered',
		style: {
			'border-width': 2,
			'border-color': COLORS.greenDark,
			'overlay-opacity': 0,
		},
	},
	{
		/* Neighbors of the hovered/focused node keep full opacity; the rest
		 * dims gently (0.55, not 0.15) so context stays readable. */
		selector: 'node.dimmed',
		style: { 'opacity': 0.55, 'text-opacity': 0.55 },
	},
	{
		selector: 'edge',
		style: {
			'line-color': '#B8B2A8',
			'width': 1.5,
			'curve-style': 'bezier',
			'opacity': 0.85,
			'target-arrow-shape': 'triangle',
			'target-arrow-color': '#B8B2A8',
			'arrow-scale': 0.7,
		},
	},
	{
		selector: 'edge[degree > 1]',
		style: { 'width': 'mapData(degree, 1, 10, 1.5, 3)' },
	},
	{
		selector: 'edge[isStub = "true"]',
		style: {
			'line-style': 'dashed',
			'line-color': '#C9C3BA',
			'opacity': 0.4,
			'target-arrow-shape': 'none',
		},
	},
	{
		selector: 'edge:selected',
		style: { 'line-color': COLORS.orangeDark, 'opacity': 1, 'width': 2.5 },
	},
	{
		selector: 'edge.hovered',
		style: { 'line-color': COLORS.orange, 'opacity': 1 },
	},
	{
		selector: 'edge.dimmed',
		style: { 'opacity': 0.35 },
	},
	{
		/* Nodes/edges hidden by the type lens filter. */
		selector: 'node.filtered-out, edge.filtered-out',
		style: { 'display': 'none' },
	},
];
