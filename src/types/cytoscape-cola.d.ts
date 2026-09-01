/**
 * Minimal type declaration for cytoscape-cola, which ships without types.
 * The plugin function mutates the cytoscape constructor to register the
 * 'cola' layout; usage is `import cola from 'cytoscape-cola'; cola(cytoscape)`.
 */
declare module 'cytoscape-cola' {
	import type cytoscape from 'cytoscape';
	const cola: (cy: typeof cytoscape) => void;
	export default cola;
}
