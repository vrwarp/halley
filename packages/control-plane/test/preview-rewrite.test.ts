import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import {
  CssRewriter,
  HtmlRewriter,
  MAX_TAG_CHARS,
  createRewriteStream,
  rewriteCss,
  rewriteKindFor,
  rewriteLocationHeader,
  rewriteMetaRefresh,
  rewriteRootRelativeUrl,
  rewriteSrcset,
  rewriteStartTag,
} from '../src/proxy/preview-rewrite.js';

const KEY = 'AbCdEfGhIjKlMnOpQrStUv';
const B = `/p/d1~${KEY}`;

function html(s: string): string {
  const r = new HtmlRewriter(B);
  return r.push(s) + r.end();
}

/** Feeds `s` in every possible two-piece split and in single characters; all must agree. */
function htmlSplits(s: string): string[] {
  const outs: string[] = [];
  for (let i = 0; i <= s.length; i++) {
    const r = new HtmlRewriter(B);
    outs.push(r.push(s.slice(0, i)) + r.push(s.slice(i)) + r.end());
  }
  const r = new HtmlRewriter(B);
  let one = '';
  for (const ch of s) one += r.push(ch);
  outs.push(one + r.end());
  return outs;
}

function cssSplits(s: string): string[] {
  const outs: string[] = [];
  for (let i = 0; i <= s.length; i++) {
    const r = new CssRewriter(B);
    outs.push(r.push(s.slice(0, i)) + r.push(s.slice(i)) + r.end());
  }
  return outs;
}

describe('root-relative addresses', () => {
  it('rewrites a single leading slash and leaves everything else', () => {
    expect(rewriteRootRelativeUrl('/images/x.png', B)).toBe(`${B}/images/x.png`);
    expect(rewriteRootRelativeUrl('/', B)).toBe(`${B}/`);
    expect(rewriteRootRelativeUrl('  /a?b=1#c', B)).toBe(`  ${B}/a?b=1#c`);
    expect(rewriteRootRelativeUrl(`/p/blog-post`, B)).toBe(`${B}/p/blog-post`);
    for (const same of [
      'https://example.org/x.png',
      'http://example.org/',
      '//cdn.example.org/x.js',
      '/\\evil.example',
      'data:image/png;base64,AAAA',
      '#top',
      'mailto:office@example.org',
      'tel:+15551234',
      'javascript:void(0)',
      'images/x.png',
      './x.png',
      '../x.png',
      '?q=1',
      '',
      `${B}/images/x.png`,
      `/p/other~${KEY}/x.png`,
    ]) {
      expect(rewriteRootRelativeUrl(same, B), same).toBe(same);
    }
  });

  it('accepts a base with a trailing slash', () => {
    expect(rewriteRootRelativeUrl('/x', `${B}/`)).toBe(`${B}/x`);
  });

  it('rewrites a root-relative Location and leaves other redirects', () => {
    expect(rewriteLocationHeader('/about/', B)).toBe(`${B}/about/`);
    expect(rewriteLocationHeader(`${B}/about/`, B)).toBe(`${B}/about/`);
    expect(rewriteLocationHeader('https://example.org/', B)).toBe('https://example.org/');
    expect(rewriteLocationHeader('//example.org/', B)).toBe('//example.org/');
    expect(rewriteLocationHeader('about/', B)).toBe('about/');
  });
});

describe('a site with its own base', () => {
  const SITE = { keyed: B, site: '/church/' };
  it('adds the site base when an address lacks it, the way the Referer routing does', () => {
    expect(rewriteRootRelativeUrl('/images/x.png', SITE)).toBe(`${B}/church/images/x.png`);
    expect(rewriteRootRelativeUrl('/church/images/x.png', SITE)).toBe(`${B}/church/images/x.png`);
    expect(rewriteRootRelativeUrl('/church', SITE)).toBe(`${B}/church`);
    expect(rewriteRootRelativeUrl('/church?x=1', SITE)).toBe(`${B}/church?x=1`);
    expect(rewriteRootRelativeUrl('/churches/', SITE)).toBe(`${B}/church/churches/`);
    expect(rewriteRootRelativeUrl(`${B}/church/x.png`, SITE)).toBe(`${B}/church/x.png`);
    expect(rewriteLocationHeader('/', SITE)).toBe(`${B}/church/`);
  });

  it('in srcset, CSS and streamed HTML alike', () => {
    expect(rewriteSrcset('/a.png 1x, /church/b.png 2x', SITE)).toBe(`${B}/church/a.png 1x, ${B}/church/b.png 2x`);
    expect(rewriteCss('a{b:url(/church/x.png)} c{d:url("/y.png")}', SITE)).toBe(
      `a{b:url(${B}/church/x.png)} c{d:url("${B}/church/y.png")}`,
    );
    const sheet = `${'.x{color:red}\n'.repeat(60)}a{b:url(/church/x.png)}c{d:url(/y.png)}`;
    const expected = rewriteCss(sheet, SITE);
    for (let i = 0; i <= sheet.length; i += 7) {
      const r = new CssRewriter(SITE);
      expect(r.push(sheet.slice(0, i)) + r.push(sheet.slice(i)) + r.end()).toBe(expected);
    }
    const r = new HtmlRewriter(SITE);
    expect(r.push('<img src="/chu') + r.push('rch/x.png"><a href="/about/">') + r.end()).toBe(
      `<img src="${B}/church/x.png"><a href="${B}/church/about/">`,
    );
  });
});

describe('HTML attributes', () => {
  it.each([
    ['<img src="/images/x.png">', `<img src="${B}/images/x.png">`],
    ["<img src='/images/x.png'>", `<img src='${B}/images/x.png'>`],
    ['<img src=/images/x.png>', `<img src=${B}/images/x.png>`],
    ['<IMG SRC="/x.png" ALT="A">', `<IMG SRC="${B}/x.png" ALT="A">`],
    ['<a href="/about/">About</a>', `<a href="${B}/about/">About</a>`],
    ['<link rel="stylesheet" href="/styles.css">', `<link rel="stylesheet" href="${B}/styles.css">`],
    ['<script type="module" src="/app.js"></script>', `<script type="module" src="${B}/app.js"></script>`],
    ['<form action="/search" method="get">', `<form action="${B}/search" method="get">`],
    ['<button formaction="/send">', `<button formaction="${B}/send">`],
    ['<video poster="/p.jpg" src="/v.mp4">', `<video poster="${B}/p.jpg" src="${B}/v.mp4">`],
    ['<source src="/a.webm" type="video/webm">', `<source src="${B}/a.webm" type="video/webm">`],
    ['<object data="/doc.pdf"></object>', `<object data="${B}/doc.pdf"></object>`],
    ['<iframe src="/embed/"></iframe>', `<iframe src="${B}/embed/"></iframe>`],
    ['<img\n  src = "/x.png"\n/>', `<img\n  src = "${B}/x.png"\n/>`],
    ['<img src="/x.png"/>', `<img src="${B}/x.png"/>`],
    ['<a href=/a/>x</a>', `<a href=${B}/a/>x</a>`],
  ])('%s', (input, expected) => {
    expect(html(input)).toBe(expected);
  });

  it('rewrites every candidate of srcset, with width and density descriptors', () => {
    expect(html('<img srcset="/a-400.jpg 400w, /a-800.jpg 800w,/a-1200.jpg 1200w" sizes="50vw">')).toBe(
      `<img srcset="${B}/a-400.jpg 400w, ${B}/a-800.jpg 800w,${B}/a-1200.jpg 1200w" sizes="50vw">`,
    );
    expect(rewriteSrcset('/a.png, /b.png 2x', B)).toBe(`${B}/a.png, ${B}/b.png 2x`);
    expect(rewriteSrcset('https://cdn.x/a.png 1x, /b.png 2x', B)).toBe(`https://cdn.x/a.png 1x, ${B}/b.png 2x`);
    expect(rewriteSrcset('  /a.png  ', B)).toBe(`  ${B}/a.png  `);
    // Without a space, a comma is part of the address (HTML's srcset rules); only a trailing one ends it
    expect(rewriteSrcset('/a.png,/b.png', B)).toBe(`${B}/a.png,/b.png`);
    expect(rewriteSrcset('/a.png, /b.png', B)).toBe(`${B}/a.png, ${B}/b.png`);
    expect(rewriteSrcset('data:image/png;base64,AA 1x, /b.png 2x', B)).toBe(`data:image/png;base64,AA 1x, ${B}/b.png 2x`);
    expect(html('<source srcset="/a.avif" type="image/avif">')).toBe(`<source srcset="${B}/a.avif" type="image/avif">`);
    expect(html('<link rel="preload" as="image" imagesrcset="/a.png 1x">')).toBe(
      `<link rel="preload" as="image" imagesrcset="${B}/a.png 1x">`,
    );
  });

  it('rewrites url() in style attributes, with real and escaped quotes', () => {
    expect(html('<div style="background: url(/bg.jpg) no-repeat">')).toBe(`<div style="background: url(${B}/bg.jpg) no-repeat">`);
    expect(html(`<div style="background-image:url('/bg.jpg')">`)).toBe(`<div style="background-image:url('${B}/bg.jpg')">`);
    expect(html(`<div style='background-image:url("/bg.jpg")'>`)).toBe(`<div style='background-image:url("${B}/bg.jpg")'>`);
    expect(html('<div style="background:url(&quot;/bg.jpg&quot;)">')).toBe(`<div style="background:url(&quot;${B}/bg.jpg&quot;)">`);
    expect(html('<div style="background:url(https://x.org/a.jpg)">')).toBe('<div style="background:url(https://x.org/a.jpg)">');
  });

  it('rewrites a meta refresh and only a refresh', () => {
    expect(html('<meta http-equiv="refresh" content="0; url=/new/">')).toBe(`<meta http-equiv="refresh" content="0; url=${B}/new/">`);
    expect(html(`<meta content="5;URL='/new/'" http-equiv="Refresh">`)).toBe(`<meta content="5;URL='${B}/new/'" http-equiv="Refresh">`);
    expect(html('<meta http-equiv="refresh" content="30">')).toBe('<meta http-equiv="refresh" content="30">');
    expect(html('<meta name="description" content="/not/an/address">')).toBe('<meta name="description" content="/not/an/address">');
    expect(html('<meta property="og:image" content="/og.png">')).toBe('<meta property="og:image" content="/og.png">');
    expect(rewriteMetaRefresh('0; url=https://example.org/', B)).toBe('0; url=https://example.org/');
  });

  it('leaves absolute, protocol-relative, data, fragment and mail addresses alone', () => {
    const same = [
      '<img src="https://cdn.example.org/x.png">',
      '<script src="//cdn.example.org/x.js"></script>',
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">',
      '<a href="#main">Skip</a>',
      '<a href="mailto:office@example.org">Mail</a>',
      '<a href="about/">Relative</a>',
      `<link href="${B}/_astro/x.css" rel="stylesheet">`,
      `<script type="module" src="${B}/@vite/client"></script>`,
    ];
    for (const s of same) expect(html(s), s).toBe(s);
  });

  it('leaves attributes that are not addresses alone', () => {
    const same = [
      '<a title="/not/an/address" data-x="/y" onclick="location.href=\'/x\'">t</a>',
      '<input value="/x" placeholder="/y">',
      '<div data-src="/lazy.jpg" class="/a">',
      '<embed data="/x">',
      '<img alt="src=/x.png">',
    ];
    for (const s of same) expect(html(s), s).toBe(s);
  });

  it('never touches JavaScript, comments, textareas or the doctype', () => {
    const same = [
      '<script>const img = "<img src=\'/x.png\'>"; fetch("/api/x"); const u = `url(/x)`;</script>',
      '<script type="module">\nimport x from "/src/x.js";\n</script>',
      '<!-- <img src="/old.png"> -->',
      '<textarea><img src="/x.png"></textarea>',
      '<title>a <img src="/x"></title>',
      '<!doctype html>',
      '<?xml version="1.0"?>',
      'a < b and c > d',
      '</div  >',
    ];
    for (const s of same) expect(html(s), s).toBe(s);
    // After the script ends, markup is rewritten again
    expect(html('<script>if (a</b) x()</script><img src="/x.png">')).toBe(
      `<script>if (a</b) x()</script><img src="${B}/x.png">`,
    );
  });

  it('rewrites url() and @import in <style> blocks', () => {
    expect(html('<style>body{background:url(/bg.png)} @import "/x.css";</style><p>')).toBe(
      `<style>body{background:url(${B}/bg.png)} @import "${B}/x.css";</style><p>`,
    );
    expect(html('<STYLE type="text/css">a{b:url("/c")}</STYLE>')).toBe(`<STYLE type="text/css">a{b:url("${B}/c")}</STYLE>`);
  });

  it('a > inside a quoted value does not end the tag', () => {
    expect(html('<img alt="a > b" src="/x.png">')).toBe(`<img alt="a > b" src="${B}/x.png">`);
  });

  it('gives the same result however the page is split into chunks', () => {
    const page = [
      '<!doctype html><html><head><meta charset="utf-8">',
      '<meta http-equiv="refresh" content="60; url=/">',
      '<style>body{background:url( "/bg.png" )}@import url(/a.css);@import \'/b.css\';</style>',
      '<!-- <img src="/comment.png"> --><script>var s = "<img src=\'/js.png\'>";</script>',
      '</head><body><img src="/images/x.png" srcset="/x-1.png 1x, /x-2.png 2x" alt="é ü 日本">',
      '<a href="https://example.org/">ext</a><div style="background:url(/d.png)"></div></body></html>',
    ].join('\n');
    const expected = html(page);
    expect(expected).toContain(`src="${B}/images/x.png"`);
    expect(expected).toContain(`url( "${B}/bg.png" )`);
    expect(expected).toContain(`<img src='/js.png'>`);
    expect(expected).toContain(`<img src="/comment.png">`);
    for (const out of htmlSplits(page)) expect(out).toBe(expected);
  });

  it('passes a tag longer than the cap through unrewritten, and keeps going after it', () => {
    const huge = `<img src="/big.png" data-x="${'a'.repeat(MAX_TAG_CHARS * 2)}">`;
    const r = new HtmlRewriter(B);
    let out = '';
    for (let i = 0; i < huge.length; i += 4096) out += r.push(huge.slice(i, i + 4096));
    out += r.push('<img src="/after.png">') + r.end();
    expect(out).toBe(`${huge}<img src="${B}/after.png">`);
    expect(r.overflowedTags).toBe(1);
  });

  it('a long <script> tag that overflows still keeps its contents unrewritten', () => {
    const tag = `<script data-x="${'a'.repeat(MAX_TAG_CHARS + 10)}">`;
    const body = 'var a = "<img src=\'/x.png\'>";</script><img src="/y.png">';
    const r = new HtmlRewriter(B);
    const out = r.push(tag) + r.push(body) + r.end();
    expect(out).toBe(`${tag}var a = "<img src='/x.png'>";</script><img src="${B}/y.png">`);
  });

  it('rewriteStartTag leaves a tag without addresses as it is', () => {
    expect(rewriteStartTag('<div class="x" hidden>', B)).toBe('<div class="x" hidden>');
  });
});

describe('CSS', () => {
  it.each([
    ['a{b:url(/x.png)}', `a{b:url(${B}/x.png)}`],
    ['a{b:url("/x.png")}', `a{b:url("${B}/x.png")}`],
    ["a{b:url('/x.png')}", `a{b:url('${B}/x.png')}`],
    ['a{b:url( /x.png )}', `a{b:url( ${B}/x.png )}`],
    ['a{b:URL(/x.png)}', `a{b:URL(${B}/x.png)}`],
    ['@import "/base.css";', `@import "${B}/base.css";`],
    ["@import '/base.css' screen;", `@import '${B}/base.css' screen;`],
    ['@import url(/base.css);', `@import url(${B}/base.css);`],
    ['@import url("/base.css");', `@import url("${B}/base.css");`],
    [
      '@font-face{src:url(/f.woff2) format("woff2"),url(/f.woff) format("woff")}',
      `@font-face{src:url(${B}/f.woff2) format("woff2"),url(${B}/f.woff) format("woff")}`,
    ],
  ])('%s', (input, expected) => {
    expect(rewriteCss(input, B)).toBe(expected);
  });

  it('leaves absolute, protocol-relative, data, fragment and relative addresses alone', () => {
    const same = [
      'a{b:url(https://x.org/a.png)}',
      'a{b:url(//x.org/a.png)}',
      'a{b:url(data:image/svg+xml;utf8,<svg/>)}',
      'a{b:url(#grad)}',
      'a{b:url(img/a.png)}',
      'a{b:url(../a.png)}',
      '@import "base.css";',
      '@import "https://fonts.example.org/css";',
      `a{b:url(${B}/a.png)}`,
    ];
    for (const s of same) expect(rewriteCss(s, B), s).toBe(s);
  });

  it('gives the same result however a stylesheet is split into chunks', () => {
    const sheet = `${'/* filler */\n'.repeat(60)}@import "/a.css";\nbody{background:url( '/bg.png' )}\n${'.x{color:red}\n'.repeat(50)}.y{b:url(/y.png)}`;
    const expected = rewriteCss(sheet, B);
    expect(expected).toContain(`url( '${B}/bg.png' )`);
    expect(expected).toContain(`url(${B}/y.png)`);
    for (const out of cssSplits(sheet)) expect(out).toBe(expected);
  });
});

describe('content types', () => {
  it('rewrites HTML and CSS in ASCII-compatible encodings only', () => {
    expect(rewriteKindFor('text/html; charset=utf-8')).toBe('html');
    expect(rewriteKindFor('TEXT/HTML')).toBe('html');
    expect(rewriteKindFor('text/css')).toBe('css');
    expect(rewriteKindFor('text/html; charset=UTF-16')).toBeNull();
    expect(rewriteKindFor('application/javascript')).toBeNull();
    expect(rewriteKindFor('image/png')).toBeNull();
    expect(rewriteKindFor('application/json')).toBeNull();
    expect(rewriteKindFor(undefined)).toBeNull();
  });
});

describe('createRewriteStream', () => {
  it('rewrites bytes and keeps multi-byte characters split across chunks intact', async () => {
    const page = Buffer.from('<p>日本語 é</p><img src="/x.png" alt="ü">', 'utf8');
    const chunks = [...page].map((b) => Buffer.from([b])); // one byte at a time
    const out = await text(Readable.from(chunks).pipe(createRewriteStream('html', B)));
    expect(out).toBe(`<p>日本語 é</p><img src="${B}/x.png" alt="ü">`);
  });

  it('rewrites a stylesheet stream', async () => {
    const out = await text(Readable.from([Buffer.from('a{b:url(/'), Buffer.from('x.png)}')]).pipe(createRewriteStream('css', B)));
    expect(out).toBe(`a{b:url(${B}/x.png)}`);
  });
});
