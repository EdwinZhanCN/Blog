/**
 * Links between notes, written as relative file links so they also work in Obsidian:
 *
 *   [Basic Commands](./basic-commands.md)
 *   [Other series](../Jetson-Yolo/introduction.md#setup)
 *
 * become the note's route on the site, /blog/jetson-yolo/basic-commands/ (lowercased,
 * as getPostHref builds it). Links that are not relative `.md` paths are left alone.
 */

import path from "node:path";

const CONTENT_DIR = path.resolve("src/content/blog");
const NOTE_LINK = /^(\.{1,2}\/[^#?]*?\.md)(#.*)?$/;

function visit(node, fn) {
	if (!node || typeof node !== "object") return;
	fn(node);
	if (Array.isArray(node.children)) {
		for (const child of node.children) visit(child, fn);
	}
}

export function remarkNoteLinks() {
	return (tree, file) => {
		const source = file.path ?? file.history?.[0];
		if (!source) return;

		visit(tree, (node) => {
			if (node.type !== "link" && node.type !== "definition") return;
			const match = node.url?.match(NOTE_LINK);
			if (!match) return;

			const target = path.resolve(path.dirname(source), decodeURI(match[1]));
			const relative = path.relative(CONTENT_DIR, target);
			if (relative.startsWith("..")) return; // outside the blog collection

			const route = relative
				.replace(/\.md$/, "")
				.split(path.sep)
				.filter(Boolean)
				.map((segment) => segment.toLowerCase())
				.join("/");
			node.url = `/blog/${route}/${match[2] ?? ""}`;
		});
	};
}
