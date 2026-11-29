// Draws the screen-tone ramp the whole site is cut from:  node scripts/make-tone.mjs
//
// One strip of a 45° dot screen, solid at one end and gone at the other. It tiles
// down the page, so 8px of it is all that has to exist. The stylesheet uses it as
// a mask: for the edge of every wipe, the rules between sections, the progress bar.

import { writeFileSync } from "node:fs";

const WIDTH = 240;
const PITCH = 8; // the tile's height; dots sit 4px apart on alternate rows
const FULL = 4.3; // at this radius the dots close up into solid ink
// The strip starts a few pixels in, leaving its first edge empty. A browser that places it
// on a half pixel samples across that edge, and solid ink there shows up as a hairline at the
// far end. The stylesheet runs its solid part over this gap (see `--x` in global.css).
const INSET = 4;

function ramp(reverse) {
	const dots = [];
	for (let column = 0; column * (PITCH / 2) < WIDTH; column += 1) {
		const x = column * (PITCH / 2) + PITCH / 4 + INSET;
		if (x > WIDTH - 2) break;
		const along = (x - INSET) / WIDTH;
		const radius = FULL * Math.pow(1 - along, 0.82);
		if (radius < 0.3) continue;
		const cx = reverse ? WIDTH - x : x;
		const cy = column % 2 === 0 ? PITCH / 4 : (PITCH * 3) / 4;
		// A dot larger than its cell spills into the tiles above and below.
		for (const y of [cy - PITCH, cy, cy + PITCH]) {
			dots.push(`<circle cx="${cx}" cy="${y}" r="${radius.toFixed(2)}"/>`);
		}
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${PITCH}" viewBox="0 0 ${WIDTH} ${PITCH}">${dots.join("")}</svg>\n`;
}

writeFileSync(new URL("../src/assets/tone-ramp.svg", import.meta.url), ramp(false));
writeFileSync(new URL("../src/assets/tone-ramp-back.svg", import.meta.url), ramp(true));
