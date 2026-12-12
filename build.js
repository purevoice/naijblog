#!/usr/bin/env node
/* ============================================================================
   build.js — a tiny, zero-framework static site generator.

   Pipeline:  content/blog/*.md  →  templates/  →  dist/
   Deps:      gray-matter (frontmatter), marked (Markdown). Nothing else.

   Run:       node build.js            one-shot build into dist/
              node build.js --watch    rebuild on change (recursive fs.watch:
                                       macOS/Windows on Node 18+, Linux on 20+)
============================================================================ */
'use strict';

const fs = require('fs');
const path = require('path');
const matter = require('gray-matter');
const { marked } = require('marked');

/* ------------------------------------------------------------ paths/config */
const ROOT = __dirname;
const DIR = {
  content:   path.join(ROOT, 'content', 'blog'),
  templates: path.join(ROOT, 'templates'),
  static:    path.join(ROOT, 'static'),
  dist:      path.join(ROOT, 'dist'),
};

const fail = (msg) => { console.error(`✖ ${msg}`); process.exit(1); };
const exists = (p) => fs.existsSync(p);
const ensureDir = (p) => fs.mkdirSync(p, { recursive: true });

if (!exists(path.join(ROOT, 'site.json'))) fail('site.json is missing from the project root.');
let site;
try { site = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.json'), 'utf8')); }
catch (err) { fail(`site.json is not valid JSON — ${err.message}`); }

site.url = String(site.url || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(site.url)) {
  fail('site.json → "url" must be the full public origin, e.g. https://myblog.netlify.app');
}
site.nav = Array.isArray(site.nav) ? site.nav : [];
site.author = site.author || '';
site.tagline = site.tagline || '';

marked.use({ gfm: true, breaks: false });

/* ---------------------------------------------------------------- utils */
const slugify = (s) => String(s).toLowerCase().trim()
  .replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');

const MONTHS = ['January','February','March','April','May','June','July',
                'August','September','October','November','December'];

function formatDate(d) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return `${MONTHS[dt.getMonth()]} ${dt.getDate()}, ${dt.getFullYear()}`;
}
const isoDate = (d) => (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
const absUrl = (p) => site.url + (String(p).startsWith('/') ? p : `/${p}`);
const absImage = (p) => /^https?:\/\//.test(p) ? p : absUrl(p);
const escapeXml = (s) => String(s)
  .replace(/[<>&'"]/g, (c) => ({ '<':'&lt;','>':'&gt;','&':'&amp;',"'":'&apos;','"':'&quot;' }[c]));

function readTime(md) {
  const words = md.trim().split(/\s+/).length;
  return Math.max(1, Math.round(words / 220));
}
function plainExcerpt(html, max = 170) {
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, '')}…` : text;
}

/* ------------------------------------------------------------ template engine
   {{ key }} / {{ a.b.c }}            value lookup (raw output — needed for HTML)
   {{#if key}} … {{else}} … {{/if}}   truthy check; empty arrays count as falsy
   {{#unless key}} … {{else}} … {{/unless}}
   {{#each key}} … {{/each}}          item fields enter scope; {{ index }} = 0-based
   {{> partials/name }}               optional include from templates/ (not used
                                      by the default templates — available if you
                                      ever want to de-duplicate markup)
   Blocks nest freely — the innermost block is always evaluated first.
----------------------------------------------------------------------------- */
const tplCache = new Map();

function loadTemplate(name, depth = 0) {
  if (depth > 6) fail(`Include depth exceeded — check for a circular {{> ${name}}} include.`);
  const rel = name.endsWith('.html') ? name : `${name}.html`;
  if (!tplCache.has(rel)) {
    const file = path.join(DIR.templates, rel);
    if (!exists(file)) fail(`Missing template: templates/${rel}`);
    tplCache.set(rel, fs.readFileSync(file, 'utf8'));
  }
  return tplCache.get(rel);
}

function lookup(ctx, keyPath) {
  return keyPath.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), ctx);
}

function expandIncludes(tpl, depth = 0) {
  return tpl.replace(/\{\{>\s*([\w./-]+)\s*\}\}/g,
    (_, name) => expandIncludes(loadTemplate(name, depth + 1), depth + 1));
}

function render(tpl, ctx) {
  tpl = expandIncludes(tpl);

  // {{#each}} — one innermost block per pass, so nesting works.
  const eachRe = /\{\{#each\s+([\w.]+)\s*\}\}((?:(?!\{\{#each\b)[\s\S])*?)\{\{\/each\}\}/;
  while (eachRe.test(tpl)) {
    tpl = tpl.replace(eachRe, (_, key, inner) => {
      const list = lookup(ctx, key);
      if (!Array.isArray(list) || list.length === 0) return '';
      return list.map((item, i) => {
        const scope = (item && typeof item === 'object') ? { ...ctx, ...item } : { ...ctx, item };
        scope.index = i;
        scope.num = i + 1;
        return render(inner, scope);
      }).join('');
    });
  }

  // {{#if}} / {{#unless}} — unified pass, innermost first, {{else}} supported.
  const condRe = /\{\{#(if|unless)\s+([\w.]+)\s*\}\}((?:(?!\{\{#(?:if|unless)\b)[\s\S])*?)\{\{\/\1\}\}/;
  while (condRe.test(tpl)) {
    tpl = tpl.replace(condRe, (_, kind, key, inner) => {
      const v = lookup(ctx, key);
      let truthy = Array.isArray(v) ? v.length > 0 : Boolean(v);
      if (kind === 'unless') truthy = !truthy;
      const [thenPart, elsePart = ''] = inner.split(/\{\{\s*else\s*\}\}/);
      return render(truthy ? thenPart : elsePart, ctx);
    });
  }

  // {{ variable }}
  tpl = tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const v = lookup(ctx, key);
    return v == null ? '' : String(v);
  });
  return tpl;
}

/* ------------------------------------------------------------------ content */
function loadPosts() {
  if (!exists(DIR.content)) {
    console.warn('  … content/blog/ does not exist yet — building an empty site.');
    return [];
  }
  const files = fs.readdirSync(DIR.content).filter((f) => /\.md(markdown)?$/i.test(f));
  if (files.length === 0) console.warn('  … content/blog/ is empty — building with zero posts.');

  const posts = [];
  for (const file of files) {
    const full = path.join(DIR.content, file);
    try {
      const { data, content } = matter(fs.readFileSync(full, 'utf8'));
      if (data.draft === true) { console.warn(`  … skipping draft: ${file}`); continue; }

      const slug = slugify(data.slug || path.basename(file, path.extname(file)));
      const html = marked.parse(content);
      const date = data.date ? new Date(data.date) : fs.statSync(full).mtime;
      if (Number.isNaN(date.getTime())) throw new Error(`unparseable date: ${data.date}`);

      posts.push({
        slug,
        title: data.title || slug,
        category: data.category || 'General',
        featuredImage: data.featuredImage || '',
        excerpt: data.description || plainExcerpt(html),
        date,
        content: html,
        readTime: readTime(content),
      });
    } catch (err) {
      console.warn(`  ⚠ skipping ${file}: ${err.message}`);
    }
  }

  posts.sort((a, b) => b.date - a.date);
  for (const p of posts) {
    p.url = `/blog/${p.slug}/`;
    p.absUrl = absUrl(p.url);
    p.dateFormatted = formatDate(p.date);
    p.dateISO = isoDate(p.date);
    p.categorySlug = slugify(p.category);
    p.categoryUrl = `/category/${p.categorySlug}/`;
    p.initial = (p.title.trim()[0] || '•').toUpperCase();   // monogram fallback for imageless mini-cards

    // Friendly warning (never fatal) when a referenced image is missing from static/.
    if (p.featuredImage.startsWith('/') && !exists(path.join(DIR.static, p.featuredImage))) {
      console.warn(`  ⚠ ${p.slug}: featuredImage "${p.featuredImage}" not found in static/ — the page still builds.`);
    }
  }
  return posts;
}

function buildCategories(posts) {
  const map = new Map();
  for (const p of posts) {
    if (!map.has(p.category)) map.set(p.category, []);
    map.get(p.category).push(p);
  }
  return [...map.entries()]
    .map(([name, list]) => ({
      name,
      slug: slugify(name),
      url: `/category/${slugify(name)}/`,
      posts: list,
      count: list.length,
      countLabel: `${list.length} ${list.length === 1 ? 'post' : 'posts'}`,
      lastmod: list[0].dateISO,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/* Related posts: same category first (newest→oldest), then fill with latest. */
function relatedPosts(post, all, limit = 4) {
  const others = all.filter((p) => p !== post);
  const sameCategory = others.filter((p) => p.category === post.category);
  const rest = others.filter((p) => p.category !== post.category);
  return [...sameCategory, ...rest].slice(0, limit);
}

/* ------------------------------------------------------------------ output */
let pageCount = 0;
function writePage(relPath, html) {
  const dest = path.join(DIR.dist, relPath);
  ensureDir(path.dirname(dest));
  fs.writeFileSync(dest, html);
  pageCount += 1;
}

function wrap(templateName, ctx) {
  const inner = render(loadTemplate(templateName), ctx);
  return render(loadTemplate('_layout'), { ...ctx, content: inner });
}

function copyDir(src, dest) {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function writeSitemap(urls) {
  const body = urls.map((u) =>
    `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n  </url>`
  ).join('\n');
  fs.writeFileSync(path.join(DIR.dist, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`);
}

function writeRobots() {
  fs.writeFileSync(path.join(DIR.dist, 'robots.txt'),
    `User-agent: *\nAllow: /\n\nSitemap: ${site.url}/sitemap.xml\n`);
}

/* ------------------------------------------------------------------- build */
function build() {
  const t0 = Date.now();
  pageCount = 0;
  fs.rmSync(DIR.dist, { recursive: true, force: true });
  ensureDir(DIR.dist);

  const posts = loadPosts();
  const categories = buildCategories(posts);
  const sitemap = [];

  const baseCtx = {
    site,
    year: new Date().getFullYear(),
    today: formatDate(new Date()),
    recentPosts: posts.slice(0, 5),
    categories,
  };

  /* index — newest post becomes the lead story */
  const [leadPost, ...feedPosts] = posts;
  writePage('index.html', wrap('index', {
    ...baseCtx,
    pageTitle: site.tagline ? `${site.name} — ${site.tagline}` : site.name,
    pageDescription: site.tagline || `The latest writing from ${site.name}.`,
    canonical: `${site.url}/`,
    ogType: 'website',
    leadPost,
    posts: feedPosts,
  }));
  sitemap.push({ loc: `${site.url}/`, lastmod: isoDate(new Date()) });

  /* individual posts */
  for (const post of posts) {
    writePage(path.join('blog', post.slug, 'index.html'), wrap('post', {
      ...baseCtx,
      pageTitle: `${post.title} — ${site.name}`,
      pageDescription: post.excerpt,
      canonical: post.absUrl,
      ogType: 'article',
      ogImage: post.featuredImage ? absImage(post.featuredImage) : '',
      ogPublished: post.dateISO,
      post,
      relatedPosts: relatedPosts(post, posts, 4),
    }));
    sitemap.push({ loc: post.absUrl, lastmod: post.dateISO });
  }

  /* category archives */
  for (const cat of categories) {
    writePage(path.join('category', cat.slug, 'index.html'), wrap('category', {
      ...baseCtx,
      pageTitle: `${cat.name} — ${site.name}`,
      pageDescription: `All posts filed under ${cat.name} on ${site.name}.`,
      canonical: absUrl(cat.url),
      ogType: 'website',
      category: cat,
      posts: cat.posts,
    }));
    sitemap.push({ loc: absUrl(cat.url), lastmod: cat.lastmod });
  }

  /* 404 — Netlify & Cloudflare Pages serve this automatically */
  writePage('404.html', render(loadTemplate('_layout'), {
    ...baseCtx,
    pageTitle: `Page not found — ${site.name}`,
    pageDescription: 'This page could not be found.',
    canonical: `${site.url}/404.html`,
    ogType: 'website',
    content: `<section class="empty-state not-found">
      <p class="kicker">Error 404</p>
      <h1 class="archive-title">Off the record</h1>
      <p>The page you asked for has been pulled from the archive.<br>
      <a href="/">Return to the front page →</a></p>
    </section>`,
  }));

  /* assets + SEO files */
  if (exists(DIR.static)) copyDir(DIR.static, DIR.dist);
  else console.warn('  … no static/ folder found — skipping assets.');
  writeSitemap(sitemap);
  writeRobots();

  console.log(`◆ ${site.name}`);
  console.log(`  ${posts.length} ${posts.length === 1 ? 'post' : 'posts'}, ` +
              `${categories.length} ${categories.length === 1 ? 'category' : 'categories'}`);
  console.log(`  ✔ ${pageCount} pages + sitemap.xml + robots.txt → dist/  (${Date.now() - t0} ms)`);
}

/* --------------------------------------------------------------------- run */
try { build(); } catch (err) { fail(err.stack || err.message); }

if (process.argv.includes('--watch')) {
  console.log('  ◷ watching content/, templates/, static/ and site.json — Ctrl+C to stop');
  let timer = null;
  const targets = [DIR.content, DIR.templates, DIR.static, path.join(ROOT, 'site.json')].filter(exists);
  for (const target of targets) {
    fs.watch(target, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        console.log('\n↻ change detected — rebuilding…');
        tplCache.clear();
        try { build(); } catch (err) { console.error(`✖ ${err.message}`); }
      }, 120);
    });
  }
}