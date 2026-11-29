// Everything about the site that isn't a post lives here.

export const SITE_TITLE = "Edwin Zhan";
export const SITE_DESCRIPTION = "Notes on systems, inference, and software design.";

export const AUTHOR = {
	name: "Edwin Zhan",
	fullName: "Zihao (Edwin) Zhan",
	email: "contact@edwinzhan.space",
};

export const NAV = [
	{ href: "/blog/", label: "Writing" },
	{ href: "/about/", label: "About" },
	{ href: "/resources/", label: "Resources" },
] as const;

/**
 * What is being built: the "Building" list on the front page.
 * Add a line and it appears there. `href` is where it lives (a GitHub repository, say);
 * until one is filled in, the row shows the name without being a link.
 */
export const BUILDING: { name: string; href: string }[] = [
  { name: "ICAP Agent",  href: "https://icap.edwinzhan.space"},
  { name: "Lumilio Photos", href: "https://docs.lumilio.org/zh-cn/" },
  { name: "Lumi", href: "https://lumi.lumilio.org" },
  { name: "LumilioCL", href: "https://launcher.lumilio.org" },
];

export const SOCIALS = [
	{ href: "https://github.com/EdwinZhanCN", label: "GitHub" },
	{ href: "https://space.bilibili.com/592046389", label: "Bilibili" },
	{ href: "/rss.xml", label: "RSS" },
] as const;

/** What a post's `status` means to a reader. Unfinished is a state, not a failure. */
export const STATUS = {
	sketch: { label: "Sketch", note: "A sketch. Unfinished on purpose, published anyway." },
	inked: { label: "Inked", note: "Finished, as far as anything is." },
	shelved: { label: "Shelved", note: "The project stopped. The note stays." },
} as const;

export type Status = keyof typeof STATUS;
