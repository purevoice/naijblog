# The Standard — a zero-lock-in static blog

Markdown in, fully-owned HTML out. One build script, two dependencies
(`gray-matter`, `marked`), no framework, no runtime JS, no lock-in.

## Quickstart

```bash
npm install
node build.js          # builds into dist/
node build.js --watch  # rebuild on change while writing
```

Preview `dist/` with any static server (`npx serve dist`).

## Project structure

```
site.json                 ← all site config (name, url, nav, footer, GA, GSC)
build.js                  ← the entire generator
content/blog/*.md         ← your posts
templates/*.html          ← real HTML with {{ holes }} — full control
static/                   ← CSS + images, copied verbatim into dist/
dist/                     ← generated output (deployed, never edited)
```

## Writing posts

Drop `.md` files into `content/blog/`. Frontmatter keys:

| key             | required | notes                                              |
|-----------------|----------|----------------------------------------------------|
| `title`         | yes      | falls back to the file slug                        |
| `date`          | yes      | `YYYY-MM-DD`; newest post becomes the front-page lead |
| `description`   | advised  | excerpts, meta description, Open Graph             |
| `category`      | no       | defaults to "General"; drives archives + related posts |
| `featuredImage` | no       | e.g. `/images/foo.jpg`. Omit it and every card renders a clean text-only variant |
| `slug`          | no       | override the URL slug                              |
| `draft`         | no       | `draft: true` skips the post                       |

Posts publish to `/blog/<slug>/`, categories to `/category/<slug>/` (clean
directory URLs, so every host serves them without rewrites).

## site.json

- `url` — **set this before deploying.** Every canonical link, Open Graph tag
  and sitemap entry is derived from it. No trailing slash.
- `nav` — header links, in order. Relative or absolute URLs.
- `googleAnalyticsId` / `searchConsoleVerification` — leave empty and nothing
  is injected; fill them in and the snippet/meta tag appears site-wide.
- Keys starting with `_` are inline documentation and are ignored.

## Template syntax (build.js)

```
{{ key }}  {{ site.name }}              value lookup (raw output)
{{#if key}} … {{else}} … {{/if}}        conditional (empty arrays = falsy)
{{#unless key}} … {{/unless}}
{{#each key}} … {{/each}}               loop; item fields enter scope
{{> partials/name }}                    optional include (unused by default)
```

The sidebar ("Recent posts", "Categories") and "Related reading" are generated
from actual content at build time — same-category posts first, then latest.
Because this layout keeps templates flat, card/sidebar markup is duplicated in
`index.html` / `category.html`; edit both, or move it into a partial.

## SEO

Each build emits `sitemap.xml` (absolute URLs from `site.json`) and
`robots.txt`, and injects canonical + Open Graph/Twitter tags into every
page via `templates/_layout.html`. A `404.html` is generated too.

## Theming

`static/styles.css` is the entire theme — all knobs are CSS custom properties
in `:root`. Swap the file to change the whole look without touching HTML/JS.

## Deploying

Push to GitHub, point Netlify or Cloudflare Pages at the repo:

- **Netlify** — `netlify.toml` is included (`npm run build`, publish `dist`).
- **Cloudflare Pages** — build command `npm run build`, output dir `dist`.

Missing folders are handled gracefully: an empty or absent `content/blog/`
builds a valid (empty) site; a missing `static/` only skips assets.