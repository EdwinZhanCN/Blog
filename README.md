# edwinzhan.space

A notebook. Astro, Markdown, and one strip of screen-tone.

## Writing

```sh
npm run new -- "A title"                    # → src/content/blog/Notes/a-title.md
npm run new -- "A title" --in Lumilio-Photos  # → filed in an existing series
npm run dev                                 # drafts are visible here, and only here
```

A note needs two things: `title` and `pubDate`. Everything else can stay empty.

| Field         | What it does                                                                 |
| ------------- | ---------------------------------------------------------------------------- |
| `description` | One line under the title and in the index.                                   |
| `order`       | Position inside its series (the folder it lives in).                         |
| `status`      | `sketch` (unfinished on purpose), `inked` (done), `shelved` (project stopped). |
| `draft`       | `true` keeps it out of the built site. It does not have to be finished to be `false`. |
| `heroImage`   | A picture shown under the note's title.                                      |
| `lang`        | Language of the prose, for typography. Defaults to `zh-Hans`.                |

Titles written as `@Series: Title` are shown without the prefix wherever the series is already named.

Obsidian callouts (`> [!note] Title`), code titles (` ```ts title="file.ts" `), and Mermaid diagrams (` ```mermaid `, optionally with `title="..."`, rendered with Pele) render the same on the site as in the vault. The vault template is `src/content/blog/_templates/Blog-Template.md`.

### Obsidian

Open **`src/content/blog/`** as the vault, not the repo root: no code, no symlinks. Its `.obsidian/` is git-ignored, so on a new machine set Files & links to: Wikilinks off · New link format *Relative path to file* · Attachment folder `./_assets` · Templater template folder `_templates`.

Pictures live next to their series in `_assets/` and are written as ordinary Markdown, `![alt](./_assets/pic.png)`. Astro resolves and optimises them; no `import` needed, so notes stay plain `.md`. Anything starting with `_` is ignored by the content collection.

The **Building** list on the front page is `BUILDING` in `src/consts.ts`: one line per project, `{ name, href }`. A project with an empty `href` is listed by name without being a link.

## Where things are

```text
src/
├── consts.ts            site title, nav, links, status wording
├── content/blog/        the notes (and the Obsidian vault); one folder per series
│   ├── _templates/      note template, not published
│   └── <series>/_assets/  that series' images
├── assets/tone-ramp*.svg  the dot screen everything is wiped with (scripts/make-tone.mjs draws it)
├── lib/markdown/        callouts, code-block titles, Mermaid diagrams, links between notes
├── scripts/app.ts       everything that answers a hand
├── styles/global.css    tokens, type, tone, rows, nav, transitions
├── styles/prose.css     reading: Chinese + English + code
└── pages/, layouts/, components/
```

Every page is ruled the same way: twelve columns, a margin of three and a body of nine. A title may run the full width; under it, what a thing is called stands in the margin (`.part-label`, which stays in view while its part is read) and the thing itself starts at the fourth column (`.part-body`, `.page-sub`), on every page. A note's contents stand in that margin too. Below 860px the margin folds away and the names sit over their bodies.

Colours are two values, `--paper` and `--ink`, in `:root` at the top of `global.css`. Anything between them is a dot screen.

There are no pictures the site makes for itself and nothing moves on its own. Two gestures do all of it:

- **Tone** is how things arrive. One ramp of dots (`tone-ramp.svg`, used as a mask and driven by `--p`) is the edge of the wipe between pages, the rule under a heading, the reading-progress strip, and the band on the home page that follows the pointer. A change of theme and a picture in a note come up through the same screen (`--dot`).
- **The cut** is how things answer a hand. A headline marked `data-cut` is sliced into strips that slip when the pointer is drawn across it (press to chop; on a phone, scrolling loosens them) and close up again. Anything with `.row` or `.inked` gets a bar of ink laid over it when pointed at; `.tape` is the same ink sliding to whatever is current in the nav and in a note's contents.

With reduced motion on, none of it moves: headlines stay whole, pages change without a wipe.

## Commands

| Command           | Action                                  |
| ----------------- | --------------------------------------- |
| `npm run dev`     | Local server at `localhost:4321`        |
| `npm run build`   | Build to `./dist/`                      |
| `npm run preview` | Serve the build locally                 |
| `npm run new`     | Start a note                            |
