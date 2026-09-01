import { graphSignature, deterministicInitialPositions } from '../utils/graphLayout';

export interface GraphCanvasNode {
	id: string;
	title: string;
	type: string;
	degree: number;
}

export interface GraphCanvasEdge {
	source: string;
	target: string;
}

export interface GraphCanvasDeps {
	registerDomEvent: (el: HTMLElement | Window, type: string, callback: (event: Event) => void) => void;
	openPath: (path: string) => Promise<void>;
	setFeedback: (message: string) => void;
	onRefresh: (refresh: () => void) => void;
	onRelayout: (relayout: () => void) => void;
}

/**
 * 知识星图(纯静态版,2026-08-27 按用户要求重写):
 * - 完全没有动力学/动画循环/rAF 常驻:打开就是一张定型图,布局一次算完(确定性),永不自行变化。
 * - 交互仅保留:悬停高亮+提示、点击打开、搜索定位、拖拽单节点(松手原地停,无回弹)。
 * - 「重排」= 按新种子立即重画(瞬时,无过渡)。
 */
export function renderGraphCanvas(
	canvas: HTMLCanvasElement,
	nodes: GraphCanvasNode[],
	edges: GraphCanvasEdge[],
	searchInput: HTMLInputElement,
	deps: GraphCanvasDeps,
): void {
	const container = canvas.parentElement;
	if (!container) return;
	const ctx = canvas.getContext('2d');
	if (!ctx) return;

	/* P0-4: 明/暗主题调色板 */
	const darkTheme = typeof document !== 'undefined' && document.body.classList.contains('theme-dark');
	const typeColors: Record<string, string> = darkTheme
		? { wiki: '#a78bfa', raw: '#34d399', inbox: '#fbbf24', note: '#60a5fa' }
		: { wiki: '#8b5cf6', raw: '#10b981', inbox: '#f59e0b', note: '#3b82f6' };

	const positions = new Map<string, { x: number; y: number; r: number }>();
	const width = (): number => container.clientWidth;
	const height = (): number => container.clientHeight;
	let signature = '';
	let seedOffset = 0;
	let sizeReady = false;

	const DPR = window.devicePixelRatio || 1;
	const resize = (): void => {
		canvas.width = Math.max(1, Math.floor(Math.max(1, width()) * DPR));
		canvas.height = Math.max(1, Math.floor(Math.max(1, height()) * DPR));
		ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
	};
	resize();

	let dragId: string | null = null;
	let hoverId: string | null = null;

	const nodeAt = (mx: number, my: number): string | null => {
		let best: string | null = null;
		let bestDist = 30;
		positions.forEach((pos, id) => {
			const d = Math.hypot(mx - pos.x, my - pos.y);
			if (d < bestDist) { bestDist = d; best = id; }
		});
		return best;
	};

	const draw = (): void => {
		ctx.clearRect(0, 0, width(), height());
		ctx.lineWidth = 1;
		ctx.strokeStyle = 'rgba(128,128,128,0.25)';
		for (const edge of edges) {
			const a = positions.get(edge.source);
			const b = positions.get(edge.target);
			if (!a || !b) continue;
			ctx.beginPath();
			ctx.moveTo(a.x, a.y);
			ctx.lineTo(b.x, b.y);
			ctx.stroke();
		}
		for (const node of nodes) {
			const pos = positions.get(node.id);
			if (!pos) continue;
			const active = hoverId === node.id || dragId === node.id;
			const color = typeColors[node.type] ?? '#3b82f6';
			ctx.beginPath();
			ctx.arc(pos.x, pos.y, pos.r, 0, Math.PI * 2);
			ctx.fillStyle = active ? color : color + 'cc';
			ctx.fill();
			if (active) {
				ctx.strokeStyle = '#ffffff';
				ctx.lineWidth = 2;
				ctx.stroke();
			}
		}
		if (hoverId) {
			const node = nodes.find((n) => n.id === hoverId);
			const pos = positions.get(hoverId);
			if (node && pos) {
				ctx.font = '12px sans-serif';
				ctx.fillStyle = darkTheme ? 'rgba(232,230,227,0.92)' : 'rgba(30,30,30,0.9)';
				const labelX = pos.x + pos.r + 4;
				ctx.fillText(node.title, Math.min(labelX, Math.max(4, width() - 100)), pos.y + 4);
			}
		}
	};

	/** 一次性确定性布局(按类型分圈、组内按度数排序),无物理、无动画。 */
	const buildLayout = (w: number, h: number): void => {
		positions.clear();
		const init = deterministicInitialPositions(nodes, w, h, seedOffset);
		init.forEach((pos, id) => positions.set(id, { x: pos.x, y: pos.y, r: pos.r }));
		signature = graphSignature(nodes, edges);
	};

	const ensureLayout = (): void => {
		const w = width();
		const h = height();
		if (w === 0 || h === 0) return;
		resize();
		const nextSig = graphSignature(nodes, edges);
		if (sizeReady && nextSig === signature) { draw(); return; }
		sizeReady = true;
		buildLayout(w, h);
		draw();
	};

	/* 首次就绪:等容器有尺寸后画一次;切换页面由 onRefresh(showPage 触发)兜底 */
	if (width() > 0 && height() > 0) {
		ensureLayout();
	} else {
		let tries = 0;
		const tryInit = (): void => {
			tries += 1;
			if (width() > 0 && height() > 0) { ensureLayout(); return; }
			if (tries < 30) window.requestAnimationFrame(tryInit);
		};
		window.requestAnimationFrame(tryInit);
	}

	deps.onRefresh((): void => {
		/* 同签名(数据没变):只重绘;数据变了:静默换布局。绝无动画。 */
		ensureLayout();
	});

	deps.onRelayout((): void => {
		seedOffset += 1;
		if (sizeReady) {
			buildLayout(width(), height());
			draw();
		}
	});

	const toLocal = (event: PointerEvent): { x: number; y: number } => {
		const rect = canvas.getBoundingClientRect();
		return { x: event.clientX - rect.left, y: event.clientY - rect.top };
	};

	deps.registerDomEvent(canvas, 'pointerdown', (event: Event) => {
		const { x, y } = toLocal(event as PointerEvent);
		dragId = nodeAt(x, y);
		if (dragId) canvas.setPointerCapture((event as PointerEvent).pointerId);
	});

	deps.registerDomEvent(canvas, 'pointermove', (event: Event) => {
		const { x, y } = toLocal(event as PointerEvent);
		if (dragId) {
			const pos = positions.get(dragId);
			if (pos) { pos.x = x; pos.y = y; draw(); }
		} else {
			hoverId = nodeAt(x, y);
			canvas.style.cursor = hoverId ? 'pointer' : 'default';
			draw();
		}
	});

	deps.registerDomEvent(canvas, 'pointerup', () => {
		/* 松手原地停:不做任何回弹动画 */
		dragId = null;
		draw();
	});

	deps.registerDomEvent(canvas, 'click', (event: Event) => {
		const { x, y } = toLocal(event as PointerEvent);
		const id = nodeAt(x, y);
		if (!id) return;
		void deps.openPath(id);
	});

	/* P2-7: 键盘可达——canvas 聚焦时 Enter 打开当前定位(搜索/hover)节点 */
	deps.registerDomEvent(canvas, 'keydown', (event: Event) => {
		const ke = event as KeyboardEvent;
		if (ke.key === 'Enter' && hoverId) {
			ke.preventDefault();
			void deps.openPath(hoverId);
		}
	});

	deps.registerDomEvent(searchInput, 'input', () => {
		const query = searchInput.value.trim().toLocaleLowerCase();
		if (!query) { hoverId = null; draw(); return; }
		const found = nodes.find((node) =>
			node.title.toLocaleLowerCase().includes(query) || node.id.toLocaleLowerCase().includes(query),
		);
		hoverId = found?.id ?? null;
		draw();
	});

	deps.registerDomEvent(window, 'resize', () => {
		resize();
		draw();
	});
}
