import type { Mounted } from "pele";

type Cleanup = () => void;

const root = document.documentElement;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

let cleanups: Cleanup[] = [];

/* ── Theme ────────────────────────────────────────────────────────────────── */

function setTheme(next: "light" | "dark") {
	const apply = () => {
		root.dataset.theme = next;
		try {
			localStorage.setItem("blog-theme", next);
		} catch {
			// The page can still change even if it can't remember.
		}
	};

	if (reduced || !document.startViewTransition) {
		apply();
		return;
	}

	// The other paper comes up through the dots (see `bloom` in global.css).
	root.dataset.switching = "";
	document.startViewTransition(apply).finished.finally(() => {
		delete root.dataset.switching;
	});
}

document.addEventListener("click", (event) => {
	if (!(event.target as Element).closest("[data-theme-toggle]")) return;
	setTheme(root.dataset.theme === "dark" ? "light" : "dark");
});

// Astro swaps <html> attributes on navigation; carry ours across.
document.addEventListener("astro:before-swap", (event) => {
	const next = (event as Event & { newDocument: Document }).newDocument.documentElement;
	next.dataset.theme = root.dataset.theme;
	next.classList.add("js");
});

/* ── Tape ─────────────────────────────────────────────────────────────────── */

/**
 * A block of ink that sits on one of a list's entries. `rest` says which one it
 * belongs on. Give it `follow` and it also goes to whichever entry is pointed at,
 * and comes back when the pointer leaves.
 */
function mountTape(host: HTMLElement, rest: () => HTMLElement | null | undefined, follow = false) {
	const tape = host.querySelector<HTMLElement>(":scope > .tape");
	if (!tape) return { sync() {}, destroy() {} };

	let hovered: HTMLElement | null = null;
	let alive = true;

	const place = (target: HTMLElement | null | undefined, instant = false) => {
		if (!target) {
			tape.classList.remove("is-on");
			return;
		}
		const x = `${target.offsetLeft}px`;
		const y = `${target.offsetTop}px`;
		const w = `${target.offsetWidth}px`;
		const h = `${target.offsetHeight}px`;

		const invisible = !tape.classList.contains("is-on") && getComputedStyle(tape).opacity === "0";
		const snap = instant || invisible;
		if (snap) tape.classList.add("is-placing");

		if (
			tape.style.getPropertyValue("--tape-x") !== x ||
			tape.style.getPropertyValue("--tape-y") !== y ||
			tape.style.getPropertyValue("--tape-w") !== w ||
			tape.style.getPropertyValue("--tape-h") !== h
		) {
			tape.style.setProperty("--tape-x", x);
			tape.style.setProperty("--tape-y", y);
			tape.style.setProperty("--tape-w", w);
			tape.style.setProperty("--tape-h", h);
		}

		if (instant) {
			tape.classList.add("is-on");
			void tape.offsetWidth;
			tape.classList.remove("is-placing");
		} else {
			if (invisible) {
				void tape.offsetWidth;
				tape.classList.remove("is-placing");
			}
			tape.classList.add("is-on");
		}
	};

	const sync = (instant = false) => place(hovered ?? rest(), instant);

	const onOver = (event: PointerEvent) => {
		const link = (event.target as Element).closest<HTMLElement>("a");
		if (!link || !host.contains(link) || link === hovered) return;
		hovered = link;
		place(link);
	};

	const onLeave = () => {
		if (!hovered) return;
		hovered = null;
		place(rest());
	};

	const onResize = () => sync(true);

	if (follow && fine) {
		host.addEventListener("pointerover", onOver);
		host.addEventListener("pointerleave", onLeave);
	}
	window.addEventListener("resize", onResize);
	sync(true);
	// Web fonts change every width once they land.
	if (document.fonts && document.fonts.status !== "loaded") {
		document.fonts.ready.then(() => {
			if (alive) sync(true);
		});
	}

	return {
		sync,
		destroy() {
			alive = false;
			host.removeEventListener("pointerover", onOver);
			host.removeEventListener("pointerleave", onLeave);
			window.removeEventListener("resize", onResize);
		},
	};
}

let navHost: HTMLElement | null = null;
let navTape: ReturnType<typeof mountTape> | null = null;
let pendingPath: string | null = null;
let pendingSignal: AbortSignal | undefined;

const normPath = (path: string) => (path.endsWith("/") ? path : `${path}/`);
const hasMoveBefore = "moveBefore" in Element.prototype;

function setNavCurrent(pathname: string) {
	if (!navHost) return;
	const current = normPath(pathname);
	for (const link of navHost.querySelectorAll("a")) {
		const path = normPath(new URL(link.href).pathname);
		const match = path === "/" ? current === "/" : current.startsWith(path);
		if (match) link.setAttribute("aria-current", "page");
		else link.removeAttribute("aria-current");
	}
}

function ensureNav(pathname = pendingPath ?? location.pathname) {
	const links = document.querySelector<HTMLElement>("[data-nav-links]");
	if (!links || links === navHost) return;
	navTape?.destroy();
	navHost = links;
	setNavCurrent(pathname);
	navTape = mountTape(links, () => links.querySelector<HTMLElement>("a[aria-current]"), true);
}

function syncNav(pathname = pendingPath ?? location.pathname, instant = false) {
	ensureNav(pathname);
	setNavCurrent(pathname);
	navTape?.sync(instant);
}

document.addEventListener("astro:before-preparation", (event) => {
	const prep = event as Event & { to: URL; signal: AbortSignal };
	pendingPath = prep.to.pathname;
	pendingSignal = prep.signal;
	prep.signal.addEventListener(
		"abort",
		() => {
			queueMicrotask(() => {
				if (pendingSignal !== prep.signal) return;
				pendingPath = null;
				pendingSignal = undefined;
				syncNav(location.pathname);
			});
		},
		{ once: true },
	);
	ensureNav(pendingPath);
	setNavCurrent(pendingPath);
	// With moveBefore, the persisted <nav> keeps its running transition across swap;
	// without it, only update early if nothing needs to wait for post-swap flush.
	if (hasMoveBefore) navTape?.sync();
});

document.addEventListener("astro:after-swap", () => {
	pendingPath = null;
	pendingSignal = undefined;
	if (!hasMoveBefore) {
		const tape = navHost?.querySelector<HTMLElement>(":scope > .tape");
		if (tape) void tape.offsetWidth;
	}
	syncNav(location.pathname);
});

/* ── The cut ──────────────────────────────────────────────────────────────── */

/** Small deterministic generator: a headline is always cut in the same places. */
function mulberry(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function hash(value: string) {
	let h = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		h ^= value.charCodeAt(index);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

type Strip = {
	node: HTMLElement;
	/** Where its middle is, down the headline, at the left edge and at the right. */
	left: number;
	right: number;
	/** How readily it slips sideways, and which way it goes when pushed from above. */
	gain: number;
	side: number;
	x: number;
	v: number;
	/** Seconds it still waits before letting go, when the headline first arrives. */
	hold: number;
};

// Heavy enough to be seen travelling, damped enough to come back without wobbling for long.
const STIFFNESS = 70;
const DAMPING = 12.5;
/** The slant of the cuts, in degrees. Negative rises to the right. */
const SLANT = -5;

function cut(element: HTMLElement): Cleanup {
	let base = element.querySelector<HTMLElement>(":scope > .cut-base");
	if (!base) {
		base = document.createElement("span");
		base.className = "cut-base";
		base.append(...element.childNodes);
		element.append(base);
	}
	element.classList.add("cut");
	// Without motion there is nothing to cut for: it stays one piece of ink.
	if (reduced) return () => {};

	const source = base;
	let strips: Strip[] = [];
	let raf = 0;
	let last = 0;
	let arrived = false;
	let lastX = Number.NaN;
	let lastY = Number.NaN;
	let reach = 60;

	function build() {
		for (const strip of strips) strip.node.remove();
		strips = [];
		const width = element.offsetWidth;
		const height = element.offsetHeight;
		if (!width || !height) return;

		const random = mulberry(hash(source.textContent ?? ""));
		const count = Math.round(clamp(height / 40, 4, 14));
		const fall = Math.tan((SLANT * Math.PI) / 180) * width;
		const step = (height + Math.abs(fall)) / count;
		reach = step * 1.5;

		// The cut lines, top to bottom: where each meets the left edge and the right.
		// They lean together and wander a little, never enough to cross.
		const lines: [number, number][] = [[-height, -height]];
		for (let index = 1; index < count; index += 1) {
			const centre = -Math.abs(fall) / 2 + step * (index + (random() - 0.5) * 0.5);
			const lean = fall / 2 + (random() - 0.5) * step * 0.3;
			lines.push([centre - lean, centre + lean]);
		}
		lines.push([height * 2, height * 2]);

		// Glyphs overhang their box, and a strip is clipped in its own space: cut a little wider.
		const over = 0.08;
		const at = ([left, right]: [number, number], t: number) => left + (right - left) * t;

		for (let index = 0; index < count; index += 1) {
			const top = lines[index];
			const bottom = lines[index + 1];
			const node = document.createElement("span");
			node.className = "cut-strip";
			node.setAttribute("aria-hidden", "true");
			node.innerHTML = source.innerHTML;
			// Each strip runs half a pixel under the next, so no seam shows at rest.
			node.style.clipPath = `polygon(${-over * 100}% ${at(top, -over).toFixed(1)}px, ${(1 + over) * 100}% ${at(top, 1 + over).toFixed(1)}px, ${(1 + over) * 100}% ${(at(bottom, 1 + over) + 0.6).toFixed(1)}px, ${-over * 100}% ${(at(bottom, -over) + 0.6).toFixed(1)}px)`;
			element.append(node);

			const against = random() < 0.28;
			strips.push({
				node,
				left: (clamp(top[0], 0, height) + clamp(bottom[0], 0, height)) / 2,
				right: (clamp(top[1], 0, height) + clamp(bottom[1], 0, height)) / 2,
				gain: against ? -(0.3 + random() * 0.5) : 0.55 + random() * 0.7,
				side: index % 2 === 0 ? 1 : -1,
				x: 0,
				v: 0,
				hold: 0,
			});
		}

		element.classList.add("is-cut");

		// The first time, the strips come in from either side and close up.
		if (!arrived) {
			arrived = true;
			strips.forEach((strip, index) => {
				strip.x = strip.side * (36 + random() * 120);
				strip.hold = 0.04 + index * 0.03;
				strip.node.style.transform = `translate3d(${strip.x.toFixed(1)}px, 0, 0)`;
			});
			element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: "ease-out" });
			wake();
		}
	}

	function tick(now: number) {
		const dt = Math.min((now - last) / 1000, 0.05) / 2;
		last = now;
		let moving = false;
		for (const strip of strips) {
			if (strip.hold > 0) {
				strip.hold -= dt * 2;
				moving = true;
				continue;
			}
			for (let pass = 0; pass < 2; pass += 1) {
				strip.v += (-STIFFNESS * strip.x - DAMPING * strip.v) * dt;
				strip.x += strip.v * dt;
			}
			// However hard it is pushed, a strip stays on the table.
			if (Math.abs(strip.x) > 210) strip.v *= 0.78;
			if (Math.abs(strip.x) < 0.05 && Math.abs(strip.v) < 2) {
				strip.x = 0;
				strip.v = 0;
				strip.node.style.transform = "";
			} else {
				moving = true;
				strip.node.style.transform = `translate3d(${strip.x.toFixed(2)}px, 0, 0)`;
			}
		}
		raf = moving ? requestAnimationFrame(tick) : 0;
		// Back in register: put the strips away and leave the headline as plain ink.
		if (!moving) element.classList.remove("is-loose");
	}

	function wake() {
		if (raf) return;
		element.classList.add("is-loose");
		last = performance.now();
		raf = requestAnimationFrame(tick);
	}

	/** Push the strips near a point: along the stroke, and apart across it. */
	function push(x: number, y: number, dx: number, dy: number) {
		const t = clamp(x / element.offsetWidth);
		for (const strip of strips) {
			const distance = (y - (strip.left + (strip.right - strip.left) * t)) / reach;
			const weight = Math.exp(-distance * distance);
			if (weight < 0.02) continue;
			strip.v += weight * (dx * strip.gain * 4.4 + dy * strip.side * 2.2);
		}
		wake();
	}

	function onMove(event: PointerEvent) {
		const rect = element.getBoundingClientRect();
		const x = event.clientX - rect.left;
		const y = event.clientY - rect.top;
		if (!Number.isNaN(lastX)) push(x, y, clamp(x - lastX, -90, 90), clamp(y - lastY, -90, 90));
		lastX = x;
		lastY = y;
	}

	function onLeave() {
		lastX = Number.NaN;
		lastY = Number.NaN;
	}

	/** A press is a chop: everything near it jumps. */
	function onDown(event: PointerEvent) {
		const rect = element.getBoundingClientRect();
		const y = event.clientY - rect.top;
		const t = clamp((event.clientX - rect.left) / rect.width);
		for (const strip of strips) {
			const distance = (y - (strip.left + (strip.right - strip.left) * t)) / (reach * 2.2);
			strip.v += Math.exp(-distance * distance) * strip.side * (520 + Math.abs(strip.gain) * 600);
		}
		wake();
	}

	// Under a finger there is no hover: the strips are loosened by the page moving instead.
	let lastScroll = window.scrollY;
	function onScroll() {
		const delta = clamp(window.scrollY - lastScroll, -70, 70);
		lastScroll = window.scrollY;
		const rect = element.getBoundingClientRect();
		if (rect.bottom < 0 || rect.top > window.innerHeight) return;
		for (const strip of strips) strip.v += delta * strip.side * Math.abs(strip.gain) * 3.4;
		wake();
	}

	build();
	let width = element.offsetWidth;
	const sizes = new ResizeObserver(() => {
		// Only a change of width re-flows the type. Height follows from it.
		if (element.offsetWidth === width && strips.length > 0) return;
		width = element.offsetWidth;
		build();
	});
	sizes.observe(element);
	// The cuts were measured against a fallback face if the web font was late.
	document.fonts?.ready.then(build);

	element.addEventListener("pointermove", onMove, { passive: true });
	element.addEventListener("pointerleave", onLeave, { passive: true });
	element.addEventListener("pointerdown", onDown, { passive: true });
	if (!fine) window.addEventListener("scroll", onScroll, { passive: true });

	return () => {
		cancelAnimationFrame(raf);
		sizes.disconnect();
		element.removeEventListener("pointermove", onMove);
		element.removeEventListener("pointerleave", onLeave);
		element.removeEventListener("pointerdown", onDown);
		window.removeEventListener("scroll", onScroll);
	};
}

function mountCuts(): Cleanup {
	const stops = [...document.querySelectorAll<HTMLElement>("[data-cut]")].map(cut);
	return () => stops.forEach((stop) => stop());
}

/* ── The band ─────────────────────────────────────────────────────────────── */

/**
 * A strip of ink that runs out into dots. Inside the element marked
 * `data-band-field`, the place where it runs out follows the pointer.
 */
function mountBand(): Cleanup {
	const band = document.querySelector<HTMLElement>("[data-band]");
	const field = band?.closest<HTMLElement>("[data-band-field]") ?? band;
	if (!band || !field || reduced) return () => {};

	const rest = Number(band.dataset.band) || 0.3;
	let p = rest;
	let target = rest;
	let raf = 0;

	const tick = () => {
		p += (target - p) * 0.12;
		const settled = Math.abs(target - p) < 0.0008;
		if (settled) p = target;
		band.style.setProperty("--p", p.toFixed(4));
		raf = settled ? 0 : requestAnimationFrame(tick);
	};
	const aim = (value: number) => {
		target = value;
		if (!raf) raf = requestAnimationFrame(tick);
	};
	const onMove = (event: PointerEvent) => {
		const rect = band.getBoundingClientRect();
		const ramp = 240 * (Number(getComputedStyle(band).getPropertyValue("--tone")) || 1);
		// The middle of the ramp sits under the pointer.
		aim(clamp((event.clientX - rect.left + ramp / 2) / (rect.width + ramp), 0.04, 1));
	};
	const onLeave = () => aim(rest);

	field.addEventListener("pointermove", onMove, { passive: true });
	field.addEventListener("pointerleave", onLeave, { passive: true });

	return () => {
		cancelAnimationFrame(raf);
		field.removeEventListener("pointermove", onMove);
		field.removeEventListener("pointerleave", onLeave);
	};
}

/* ── Arrivals ─────────────────────────────────────────────────────────────── */

function mountReveals(): Cleanup {
	const nodes = [...document.querySelectorAll<HTMLElement>("[data-reveal], [data-tone-in]")];
	if (nodes.length === 0) return () => {};

	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				entry.target.classList.add("is-in");
				observer.unobserve(entry.target);
			}
		},
		{ rootMargin: "0px 0px -8% 0px" },
	);
	for (const node of nodes) {
		if (node.dataset.delay) node.style.setProperty("--delay", `${node.dataset.delay}s`);
		observer.observe(node);
	}
	return () => observer.disconnect();
}

/* ── Reading ──────────────────────────────────────────────────────────────── */

function frameCode(prose: HTMLElement) {
	for (const pre of prose.querySelectorAll<HTMLPreElement>("pre")) {
		if (pre.parentElement?.classList.contains("code") || pre.closest("[data-mermaid]")) continue;

		const figure = document.createElement("figure");
		figure.className = "code";

		const bar = document.createElement("figcaption");
		bar.className = "code-bar";
		const name = document.createElement("span");
		name.textContent = pre.dataset.title ?? pre.dataset.lang ?? "text";
		if (pre.dataset.title) name.classList.add("is-file");

		const copy = document.createElement("button");
		copy.type = "button";
		copy.className = "code-copy inked";
		copy.textContent = "Copy";
		copy.addEventListener("click", async () => {
			try {
				await navigator.clipboard.writeText(pre.querySelector("code")?.innerText ?? pre.innerText);
				copy.textContent = "Copied";
			} catch {
				copy.textContent = "Press ⌘C";
			}
			window.setTimeout(() => (copy.textContent = "Copy"), 1600);
		});

		bar.append(name, copy);
		pre.replaceWith(figure);
		figure.append(bar, pre);
	}

	for (const table of prose.querySelectorAll("table")) {
		if (table.parentElement?.classList.contains("table-scroll")) continue;
		const scroller = document.createElement("div");
		scroller.className = "table-scroll";
		table.replaceWith(scroller);
		scroller.append(table);
	}

	// Pictures come up through the screen as they are reached.
	if (!reduced) {
		for (const image of prose.querySelectorAll<HTMLImageElement>("img")) image.dataset.toneIn = "";
	}
}

function mountZoom(prose: HTMLElement): Cleanup {
	let overlay: HTMLElement | undefined;

	const close = () => {
		const current = overlay;
		if (!current) return;
		overlay = undefined;
		current.classList.remove("is-open");
		window.setTimeout(() => current.remove(), 400);
	};

	const open = (image: HTMLImageElement) => {
		overlay = document.createElement("div");
		overlay.className = "zoom";
		overlay.setAttribute("role", "dialog");
		overlay.setAttribute("aria-label", image.alt || "Image");
		const copy = document.createElement("img");
		copy.src = image.currentSrc || image.src;
		copy.alt = image.alt;
		overlay.append(copy);
		document.body.append(overlay);
		requestAnimationFrame(() => overlay?.classList.add("is-open"));
	};

	const onClick = (event: MouseEvent) => {
		const target = event.target as HTMLElement;
		if (overlay) {
			close();
			return;
		}
		if (target instanceof HTMLImageElement && prose.contains(target)) open(target);
	};
	const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();

	document.addEventListener("click", onClick);
	document.addEventListener("keydown", onKey);
	window.addEventListener("scroll", close, { passive: true });

	return () => {
		document.removeEventListener("click", onClick);
		document.removeEventListener("keydown", onKey);
		window.removeEventListener("scroll", close);
		overlay?.remove();
	};
}

function resolveDiagramFonts(host: HTMLElement): { fontFamily?: string; fontFamilyMono?: string } {
	const fontFamily = getComputedStyle(host).fontFamily || undefined;
	const probe = document.createElement("span");
	probe.style.cssText =
		"position:fixed;visibility:hidden;pointer-events:none;font-family:var(--font-mono)";
	host.append(probe);
	try {
		const fontFamilyMono = getComputedStyle(probe).fontFamily || undefined;
		return { fontFamily, fontFamilyMono };
	} finally {
		probe.remove();
	}
}

function mountDiagrams(prose: HTMLElement, onLayout: () => void): Cleanup {
	const stages = [...prose.querySelectorAll<HTMLElement>("[data-mermaid-stage]")].filter(
		(stage) => stage.dataset.source && !stage.closest(".is-error"),
	);
	if (stages.length === 0) return () => {};

	let alive = true;
	const mounted: Mounted[] = [];

	void (async () => {
		try {
			const { mountAsync } = await import("pele/lazy");
			if (!alive) return;

			const fonts = resolveDiagramFonts(stages[0]);
			await Promise.all(
				stages.map(async (stage) => {
					const source = stage.dataset.source;
					if (!alive || !source) return;

					const instance = await mountAsync(stage, source, {
						...fonts,
						zoom: "auto",
						onRender: () => {
							if (alive) onLayout();
						},
						onError(error) {
							console.warn("[mermaid]", error);
						},
					});
					if (!alive) {
						instance.destroy();
						return;
					}
					mounted.push(instance);
				}),
			);
		} catch (error) {
			// Leave the build-time SVG in place if the lazy runtime fails to load.
			console.warn("[mermaid]", error);
		}
	})();

	return () => {
		alive = false;
		for (const instance of mounted) instance.destroy();
		mounted.length = 0;
	};
}

function mountReading(): Cleanup {
	const prose = document.querySelector<HTMLElement>("[data-prose]");
	if (!prose) return () => {};

	const stops: Cleanup[] = [];
	frameCode(prose);
	stops.push(mountZoom(prose));

	const bar = document.querySelector<HTMLElement>("[data-progress]");
	const toc = document.querySelector<HTMLElement>("[data-toc]");
	const list = toc?.querySelector<HTMLElement>("ol") ?? null;
	const links = list ? [...list.querySelectorAll<HTMLAnchorElement>("a")] : [];
	const byId = new Map(links.map((link) => [decodeURIComponent(link.hash.slice(1)), link]));
	const headings = [...prose.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id]")].filter(
		(heading) => byId.has(heading.id),
	);
	const headingsById = new Map(headings.map((heading) => [heading.id, heading]));
	let current: HTMLAnchorElement | undefined;
	const tape = list ? mountTape(list, () => current) : undefined;

	let pinned:
		| { link: HTMLAnchorElement; target: HTMLElement; scrollY: number; settled: boolean }
		| undefined;
	let pinTimer = 0;

	const clearPinned = () => {
		if (!pinned) return;
		pinned = undefined;
		window.clearTimeout(pinTimer);
		pinTimer = 0;
	};

	const setCurrent = (link: HTMLAnchorElement | undefined) => {
		if (link === current) return;
		current?.removeAttribute("aria-current");
		link?.setAttribute("aria-current", "true");
		current = link;
		tape?.sync();

		if (link && toc && toc.scrollHeight > toc.clientHeight) {
			const linkRect = link.getBoundingClientRect();
			const tocRect = toc.getBoundingClientRect();
			const pad = 12;
			if (linkRect.top - tocRect.top < pad) {
				toc.scrollTop += linkRect.top - tocRect.top - pad;
			} else if (linkRect.bottom - tocRect.top > toc.clientHeight - pad) {
				toc.scrollTop += linkRect.bottom - tocRect.top - toc.clientHeight + pad;
			}
		}
	};

	const read = () => {
		// The strip across the top: ink as far as has been read, dots ahead of it.
		if (bar) {
			const rect = prose.getBoundingClientRect();
			const view = window.innerHeight;
			const span = rect.height - view * 0.4;
			const progress = span > 0 ? clamp((view * 0.4 - rect.top) / span) : rect.top <= 0 ? 1 : 0;
			bar.style.setProperty("--p", progress.toFixed(4));
		}

		if (headings.length === 0) return;

		if (pinned) {
			if (!pinned.settled) {
				pinned.scrollY = window.scrollY;
				setCurrent(pinned.link);
				return;
			}
			const rect = pinned.target.getBoundingClientRect();
			if (
				Math.abs(window.scrollY - pinned.scrollY) <= 4 &&
				rect.top >= 0 &&
				rect.top < window.innerHeight
			) {
				setCurrent(pinned.link);
				return;
			}
			clearPinned();
		}

		// The contents: the tape sits on the section being read.
		const scrollPadding = Number.parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
		let heading: HTMLElement | undefined;
		for (const candidate of headings) {
			const scrollMargin = Number.parseFloat(getComputedStyle(candidate).scrollMarginTop) || 0;
			const threshold = Math.max(scrollPadding + scrollMargin + 48, 120);
			if (candidate.getBoundingClientRect().top <= threshold) heading = candidate;
		}
		if (
			window.scrollY > 0 &&
			window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2
		) {
			const last = headings[headings.length - 1];
			if (last && last.getBoundingClientRect().top < window.innerHeight) heading = last;
		}
		setCurrent(heading && byId.get(heading.id));
	};

	let queued = false;
	const onScroll = () => {
		if (queued) return;
		queued = true;
		requestAnimationFrame(() => {
			queued = false;
			read();
		});
	};

	const onTocClick = (event: MouseEvent) => {
		if (
			event.defaultPrevented ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			event.shiftKey
		) {
			return;
		}
		const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
		if (!link || !list?.contains(link)) return;
		const id = decodeURIComponent(link.hash.slice(1));
		const target = headingsById.get(id);
		if (!target) return;

		clearPinned();
		pinned = { link, target, scrollY: window.scrollY, settled: false };
		pinTimer = window.setTimeout(() => {
			if (!pinned) return;
			pinned.settled = true;
			pinned.scrollY = window.scrollY;
		}, 150);
		setCurrent(link);
	};

	const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
	const onManualScrollKey = (event: KeyboardEvent) => {
		if (scrollKeys.has(event.key)) clearPinned();
	};

	stops.push(mountDiagrams(prose, onScroll));
	read();
	list?.addEventListener("click", onTocClick);
	window.addEventListener("wheel", clearPinned, { passive: true });
	window.addEventListener("touchmove", clearPinned, { passive: true });
	window.addEventListener("keydown", onManualScrollKey);
	window.addEventListener("scroll", onScroll, { passive: true });
	window.addEventListener("resize", onScroll);
	stops.push(() => {
		clearPinned();
		list?.removeEventListener("click", onTocClick);
		window.removeEventListener("wheel", clearPinned);
		window.removeEventListener("touchmove", clearPinned);
		window.removeEventListener("keydown", onManualScrollKey);
		window.removeEventListener("scroll", onScroll);
		window.removeEventListener("resize", onScroll);
		tape?.destroy();
	});

	return () => stops.forEach((stop) => stop());
}

/* ── Life cycle ───────────────────────────────────────────────────────────── */

function mount() {
	ensureNav();
	// Reading comes first: it marks the pictures the arrivals then watch for.
	cleanups = [mountCuts(), mountBand(), mountReading(), mountReveals()];
}

function unmount() {
	for (const cleanup of cleanups) cleanup();
	cleanups = [];
}

document.addEventListener("astro:page-load", mount);
document.addEventListener("astro:before-swap", unmount);
