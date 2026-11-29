/**
 * Mermaid diagrams via Pele.
 *
 *   ```mermaid
 *   flowchart LR
 *     A --> B
 *   ```
 *
 * Pre-renders each diagram to SVG at build time so pages paint immediately
 * without JavaScript, while keeping the source on the container so the client
 * can re-lay out for the viewport width and attach zoom controls.
 */

import { render } from "pele";

const FONT_SANS =
	'"Inter Variable", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';
const FONT_MONO =
	'"JetBrains Mono Variable", "SF Mono", ui-monospace, Menlo, "PingFang SC", monospace';

function visit(node, fn) {
	if (!node || typeof node !== "object") return;
	fn(node);
	if (Array.isArray(node.children)) {
		for (const child of node.children) visit(child, fn);
	}
}

function escapeHtml(value) {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function parseTitle(meta) {
	const match = (meta ?? "").match(/title=(?:"([^"]*)"|'([^']*)'|(\S+))/);
	return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

export function remarkMermaid() {
	return (tree, file) => {
		let index = 0;

		visit(tree, (node) => {
			if (node.type !== "code" || node.lang?.toLowerCase() !== "mermaid") return;

			const source = node.value ?? "";
			const title = parseTitle(node.meta);
			const caption = title
				? `<figcaption class="diagram-bar"><span class="is-file">${escapeHtml(title)}</span></figcaption>`
				: "";

			let body;
			let isError = false;
			try {
				const { svg } = render(source, {
					idPrefix: `pele-${++index}`,
					fontFamily: FONT_SANS,
					fontFamilyMono: FONT_MONO,
				});
				body = svg;
			} catch (error) {
				isError = true;
				const where = file.path ?? file.history?.[0] ?? "markdown";
				const message = error instanceof Error ? error.message : String(error);
				console.warn(`[mermaid] Failed to render diagram in ${where}: ${message}`);
				body = `<p class="diagram-error">${escapeHtml(message)}</p><pre class="diagram-raw"><code>${escapeHtml(source)}</code></pre>`;
			}

			node.type = "html";
			node.value = `<figure class="${isError ? "diagram is-error" : "diagram"}" data-mermaid>${caption}<div class="diagram-stage" data-mermaid-stage data-source="${escapeHtml(source)}">${body}</div></figure>`;
			delete node.lang;
			delete node.meta;
		});
	};
}
