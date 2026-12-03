import { describe, it, expect } from 'vitest';
import { renderMarkdown, renderInline, esc } from './markdown.js';

describe('esc', () => {
  it('escapes the five HTML characters', () => {
    expect(esc(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });
});

describe('renderMarkdown — blocks', () => {
  it('renders headings', () => {
    expect(renderMarkdown('# A')).toContain('<h1>A</h1>');
    expect(renderMarkdown('### C')).toContain('<h3>C</h3>');
  });

  it('renders unordered and ordered lists', () => {
    const ul = renderMarkdown('- one\n- two');
    expect(ul).toContain('<ul><li>one</li><li>two</li></ul>');
    const ol = renderMarkdown('1. first\n2. second');
    expect(ol).toContain('<ol><li>first</li><li>second</li></ol>');
  });

  it('renders a table with head and body', () => {
    const html = renderMarkdown('| A | B |\n|---|---|\n| 1 | 2 |');
    expect(html).toContain('<th>A</th>');
    expect(html).toContain('<td>2</td>');
    expect(html).toContain('<thead>');
    expect(html).toContain('<tbody>');
  });

  it('renders fenced code and escapes its content', () => {
    const html = renderMarkdown('```\n<b>x</b> **not bold**\n```');
    expect(html).toContain('<pre><code>&lt;b&gt;x&lt;/b&gt; **not bold**</code></pre>');
  });

  it('closes an unclosed fence', () => {
    expect(renderMarkdown('```\n<i>')).toContain('<pre><code>&lt;i&gt;</code></pre>');
  });

  it('renders blockquote and rule', () => {
    expect(renderMarkdown('> hi')).toContain('<blockquote>');
    expect(renderMarkdown('---')).toContain('<hr>');
  });
});

describe('renderInline', () => {
  it('renders bold, italic and code', () => {
    expect(renderInline('**b** *i* `c`')).toBe('<strong>b</strong> <em>i</em> <code>c</code>');
  });

  it('does not treat snake_case as italic', () => {
    expect(renderInline('my_package_name')).toBe('my_package_name');
  });

  it('does not format inside code spans', () => {
    expect(renderInline('`a*b*c`')).toBe('<code>a*b*c</code>');
  });

  it('renders https links with safe rel', () => {
    const html = renderInline('[site](https://example.com/a?x=1&y=2)');
    expect(html).toContain('href="https://example.com/a?x=1&amp;y=2"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('>site</a>');
  });

  it('renders http links', () => {
    expect(renderInline('[a](http://example.com)')).toContain('href="http://example.com"');
  });
});

describe('renderMarkdown — XSS safety', () => {
  it('neutralises <script> in paragraphs, headings, tables and lists', () => {
    const md = [
      '# <script>alert(1)</script>',
      '<script>alert(2)</script>',
      '- <script>alert(3)</script>',
      '| <script>x</script> |',
      '|---|',
      '| <script>y</script> |',
    ].join('\n');
    const html = renderMarkdown(md);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script&gt;');
  });

  it('neutralises raw HTML tags and event handlers', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)> <a href="x" onclick="y">z</a>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<a href="x"');
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:x',
    '/relative/path',
    '//evil.example.com',
    'ftp://example.com',
    'https://exa mple.com',
  ])('does not emit an anchor for %s', (url) => {
    const html = renderMarkdown(`[click](${url})`);
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('href=');
    expect(html).toContain('click');
    expect(html).not.toMatch(/<script/i);
  });

  it('cannot break out of the href attribute', () => {
    const html = renderMarkdown('[x](https://e.com/"onmouseover="alert(1))');
    expect(html).not.toMatch(/href="[^"]*"\s*onmouseover/);
    expect(html).not.toContain('"onmouseover="');
  });

  it('strips NUL bytes so placeholders cannot be forged', () => {
    const html = renderMarkdown('`<script>`\u00000\u0000');
    expect(html).not.toContain('\u0000');
    expect(html).not.toMatch(/<script/i);
  });
});
