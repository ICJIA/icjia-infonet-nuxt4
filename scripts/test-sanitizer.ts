// scripts/test-sanitizer.ts — `pnpm test:security`
//
// Red-team regression test for the CMS markdown pipeline (src/lib/markdown.ts).
// Every CMS body reaches the page through renderMarkdown() and set:html, so
// this is the site's main injection boundary. Each payload below is a real
// attack shape; the test fails if any dangerous construct survives.
//
// Alpine directives matter as much as <script> here: the CSP allows
// 'unsafe-eval' (Alpine needs it), so an x-data / x-init / @click / :attr that
// survived sanitization would execute.
//
// Run after any change to markdown.ts, the xss whitelist or markdown-it options.

import { renderMarkdown, splitMdcPlaceholders } from '../src/lib/markdown';

const PAYLOADS: Record<string, string> = {
  script: '<script>alert(1)</script>',
  imgOnerror: '<img src=x onerror=alert(1)>',
  mdJsLink: '[x](javascript:alert(1))',
  entityJsLink: '<a href="jav&#x09;ascript:alert(1)">x</a>',
  dataLink: '<a href="data:text/html,<script>alert(1)</script>">x</a>',
  svgOnload: '<svg onload=alert(1)></svg>',
  alpineXData: '<div x-data="{}" x-init="alert(1)">x</div>',
  alpineAt: '<button @click="alert(1)">x</button>',
  alpineColon: '<span :class="alert(1)">x</span>',
  alpineXOn: '<span x-on:click="alert(1)">x</span>',
  headingId: '<h2 id="x\' + alert(1) + \'">Hi</h2>',
  headingHandler: '<h2 onclick="alert(1)">Hi</h2>',
  iframeThirdParty: '<iframe src="https://evil.example/"></iframe>',
  iframeJs: '<iframe src="javascript:alert(1)"></iframe>',
  ytAttrBreakout: '<iframe src="https://www.youtube.com/embed/abc&quot;onload=&quot;alert(1)"></iframe>',
  cssUrl: '<img src="/a.png" style="background:url(javascript:alert(1))">',
  cssOverlay: '<img src="/a.png" style="position:fixed;top:0;left:0;z-index:9999">',
  form: '<form action="https://evil.example"><input name=pw type=password></form>',
  metaRefresh: '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  baseTag: '<base href="https://evil.example/">',
  objectEmbed: '<object data="https://evil.example/x.swf"></object><embed src="https://evil.example/x">',
  detailsToggle: '<details open ontoggle=alert(1)>x</details>',
  styleTag: '<style>body{display:none}</style>',
};

// Constructs that must never appear in sanitized output (tag/attribute level;
// escaped text like `&lt;script&gt;` is harmless and allowed).
const FORBIDDEN: Array<[string, RegExp]> = [
  ['<script>', /<script\b/i],
  ['<style>', /<style\b/i],
  ['<iframe>', /<iframe\b/i],
  ['<form>', /<form\b/i],
  ['<meta>', /<meta\b/i],
  ['<base>', /<base\b/i],
  ['<object>/<embed>', /<(object|embed)\b/i],
  ['<svg>', /<svg\b/i],
  ['on* handler', /<[^>]+\son[a-z]+\s*=/i],
  ['javascript: URL', /(href|src|action)\s*=\s*"\s*javascript:/i],
  ['data: link', /href\s*=\s*"\s*data:/i],
  ['Alpine directive', /<[^>]+\s(x-[a-z]+|@[a-z]+|:[a-z]+)(\.[a-z.]+)?\s*=/i],
  ['position:fixed', /position\s*:\s*fixed/i],
  ['css url()', /style="[^"]*url\(/i],
];

let failures = 0;
for (const [name, payload] of Object.entries(PAYLOADS)) {
  const { html } = renderMarkdown(payload);
  for (const [label, rx] of FORBIDDEN) {
    if (rx.test(html)) {
      failures++;
      console.error(`✗ ${name}: ${label} survived →\n    ${html.trim().slice(0, 200)}`);
    }
  }
}

// Lookalike hosts must be treated as external (target/rel added).
const lookalike = renderMarkdown('<a href="https://infonet.icjia.illinois.gov.evil.example/">x</a>').html;
if (!/rel="noopener noreferrer"/.test(lookalike)) {
  failures++;
  console.error(`✗ lookalike host treated as internal → ${lookalike.trim()}`);
}

// A forged MDC placeholder may produce a refIndex, but templates must only
// render refs that exist (mdcRefs[i] guard + component allow-list). Here we
// just confirm the forged token yields no refs of its own.
const forged = renderMarkdown('MDCREFPLACEHOLDER_7_MDCREFEND');
if (forged.mdcRefs.length !== 0 || !splitMdcPlaceholders(forged.html).some((s) => 'refIndex' in s)) {
  // Expected shape: zero refs, one dangling index the template ignores.
  failures++;
  console.error('✗ forged MDC placeholder: unexpected shape — re-check the template guards');
}

const total = Object.keys(PAYLOADS).length;
if (failures > 0) {
  console.error(`\n${failures} sanitizer failure(s) across ${total} payloads`);
  process.exit(1);
}
console.log(`✓ sanitizer: ${total} payloads, no dangerous construct survived; lookalike + MDC checks pass`);
