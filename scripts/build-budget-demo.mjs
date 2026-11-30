import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Package the real Vue dashboard and its synthetic data for a double-click, offline preview.
const root = fileURLToPath(new URL('../', import.meta.url)),
  dist = join(root, 'apps/web/dist');
const page = readFileSync(join(dist, 'index.html'), 'utf8');
const entry = page.match(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/)?.[1];
const styles = [...page.matchAll(/<link rel="stylesheet"[^>]*href="(\/assets\/[^"]+\.css)"/g)];
if (!entry || !styles.length) throw Error('Build the web dashboard before packaging the demo');
const js = await build({
  entryPoints: [join(dist, entry)],
  bundle: true,
  format: 'esm',
  minify: true,
  write: false,
  legalComments: 'inline',
});
const css = styles.map((m) => readFileSync(join(dist, m[1]), 'utf8')).join('\n');
const code = js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const head = page
  .replace(/<script\b[^>]*src="[^"]+"[^>]*><\/script>/g, '')
  .replace(/<link\b[^>]*(?:modulepreload|stylesheet)[^>]*>/g, '');
const init =
  'const u=new URL(location.href);if(u.searchParams.get("demo")!=="1"){u.searchParams.set("demo","1");u.hash="budgets";location.replace(u.href);}else if(!u.hash){location.hash="budgets";}';
mkdirSync(join(root, 'artifacts'), { recursive: true });
writeFileSync(
  join(root, 'artifacts', 'family-budget-demo.html'),
  head
    .replace('</head>', () => '<style>' + css + '</style><script>' + init + '</script></head>')
    .replace('</body>', () => '<script type="module">' + code + '</script></body>'),
);
