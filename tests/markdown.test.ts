import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../src/ui/Markdown.js';
import {
  parseInlineTokens,
  parseMarkdownBlocks,
  sanitizeMarkdownUrl,
} from '../src/ui/markdown-parser.js';

function renderMd(content: string): string {
  return renderToStaticMarkup(
    createElement(Markdown, {
      content,
      tableAriaLabel: 'Table',
      taskDoneLabel: 'Completed',
      taskTodoLabel: 'Not completed',
    }),
  );
}

describe('Markdown parser & safe React renderer', () => {
  it('renders headings h1-h6 offset to h4-h6 and keeps #123 as plain text', () => {
    const html = renderMd(
      ['# H1', '## H2', '### H3', '#### H4', '##### H5', '###### H6', '#123 issue'].join('\n'),
    );
    expect(html).toContain('<h4 class="ab-md-h1">H1</h4>');
    expect(html).toContain('<h4 class="ab-md-h2">H2</h4>');
    expect(html).toContain('<h5 class="ab-md-h3">H3</h5>');
    expect(html).toContain('<h6 class="ab-md-h4">H4</h6>');
    expect(html).toContain('<h6 class="ab-md-h4">H5</h6>');
    expect(html).toContain('<h6 class="ab-md-h4">H6</h6>');
    expect(html).toContain('<p>#123 issue</p>');
  });

  it('supports nested ordered and unordered lists across 2/3/4-space indents with CJK and inline code', () => {
    const sample = [
      '### Completed changes (`services/router`)',
      '1. `router/config_gen.py`:',
      '   - Added `INTERNAL_DOMAIN = "app.example.test"`;',
      '   - Updated `if enable_internal:` branch (`alpha`/`beta`) and kept **strict** opt-in.',
      '2. `worker.py`:',
      '  - Synced `INTERNAL_DOMAIN`;',
      '    - Deep child item',
      '3. Next step:',
      '    - Run `pytest` across **Service Portal** tests.',
    ].join('\n');

    const blocks = parseMarkdownBlocks(sample);
    expect(blocks[0].type).toBe('heading');
    expect(blocks[1].type).toBe('list');
    if (blocks[1].type !== 'list') throw new Error('Expected list');
    expect(blocks[1].ordered).toBe(true);
    expect(blocks[1].items).toHaveLength(3);
    expect(blocks[1].items[0].blocks[1]?.type).toBe('list');
    const secondNested = blocks[1].items[1].blocks[1];
    expect(secondNested?.type).toBe('list');
    if (secondNested?.type === 'list') {
      expect(secondNested.items[0].blocks[1]?.type).toBe('list');
    }

    const html = renderMd(sample);
    expect(html).toContain('<h5 class="ab-md-h3">Completed changes (<code>services/router</code>)</h5>');
    expect(html).toContain('<code>alpha</code>/<code>beta</code>');
    expect(html).toContain('<strong>strict</strong>');
    expect(html).toContain('<strong>Service Portal</strong>');
    expect(html).toContain('<ol>');
    expect(html).toContain('<ul>');
    expect(html).toContain('Deep child item');
  });

  it('supports GFM task lists, blockquotes, horizontal rules, and fenced code blocks', () => {
    const sample = [
      '- [x] Unit tests passed',
      '- [ ] Pending rollout',
      '',
      '> Quoted note',
      '> with second line',
      '',
      '---',
      '',
      '```ts',
      'const ok = true;',
      'if (a < b && b > 0) console.log(ok);',
      '```',
      '',
      '~~~',
      'unclosed tilde fence',
    ].join('\n');

    const html = renderMd(sample);
    expect(html).toContain('class="ab-md-task-item"');
    expect(html).toContain('checked=""');
    expect(html).toContain('aria-label="Completed"');
    expect(html).toContain('aria-label="Not completed"');
    expect(html).toContain('<blockquote><p>Quoted note<br/>with second line</p></blockquote>');
    expect(html).toContain('<hr/>');
    expect(html).toContain('<div class="ab-md-code-lang">ts</div>');
    expect(html).toContain('&lt; b &amp;&amp; b &gt; 0');
    expect(html).toContain('unclosed tilde fence');
  });

  it('supports GFM tables with alignments and pipes inside inline code or escaped pipes', () => {
    const sample = [
      '| Key | Mode | Score |',
      '| :--- | :---: | ---: |',
      '| `a | b` | alpha \\| beta | 100 |',
      '| ok | **yes** | 99 |',
    ].join('\n');

    const html = renderMd(sample);
    expect(html).toContain('role="region" aria-label="Table"');
    expect(html).toContain('<th scope="col" class="ab-md-align-left">Key</th>');
    expect(html).toContain('<th scope="col" class="ab-md-align-center">Mode</th>');
    expect(html).toContain('<th scope="col" class="ab-md-align-right">Score</th>');
    expect(html).toContain('<td class="ab-md-align-left"><code>a | b</code></td>');
    expect(html).toContain('<td class="ab-md-align-center">alpha | beta</td>');
    expect(html).toContain('<td class="ab-md-align-center"><strong>yes</strong></td>');
  });

  it('protects snake_case identifiers from turning into italics and supports CJK-adjacent emphasis', () => {
    const inline = parseInlineTokens('Check config_gen.py, allow_home, _validate_config(), and **重要**与*斜体*以及~~旧~~。');
    expect(inline.some((n) => n.type === 'em')).toBe(true);
    const html = renderMd('Check config_gen.py, allow_home, _validate_config(), and **重要**与*斜体*以及~~旧~~。');
    expect(html).toContain('config_gen.py');
    expect(html).toContain('allow_home');
    expect(html).toContain('_validate_config()');
    expect(html).not.toContain('<em>validate');
    expect(html).not.toContain('<em>gen');
    expect(html).toContain('<strong>重要</strong>');
    expect(html).toContain('<em>斜体</em>');
    expect(html).toContain('<del>旧</del>');
  });

  it('strictly escapes raw HTML, blocks unsafe URLs and remote images, and omits inline styles', () => {
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('JAVASCRIPT:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeMarkdownUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('file:///etc/passwd')).toBeNull();
    expect(sanitizeMarkdownUrl('//evil.example/x')).toBeNull();
    expect(sanitizeMarkdownUrl('https://example.com/docs?a=1&b=2')).toBe('https://example.com/docs?a=1&b=2');

    const payload = [
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '<svg onload=alert(2)></svg>',
      '[js](javascript:alert(1)) [upper](JAVASCRIPT:alert(2)) [data](data:text/html,hi) [vbs](vbscript:1) [file](file:///tmp/a) [rel](//evil.test)',
      '[safe](https://example.com/guide) and bare https://example.com/page.',
      '![remote diagram](https://example.com/pixel.png)',
    ].join('\n');

    const html = renderMd(payload);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
    expect(html).not.toContain('href="vbscript:');
    expect(html).not.toContain('href="file:');
    expect(html).not.toContain('href="//evil.test');
    expect(html).not.toContain('style="');
    expect(html).toContain('<a href="https://example.com/guide" target="_blank" rel="noopener noreferrer" class="ab-md-link">safe</a>');
    expect(html).toContain('<a href="https://example.com/page" target="_blank" rel="noopener noreferrer" class="ab-md-link">https://example.com/page</a>.');
    expect(html).toContain('<a href="https://example.com/pixel.png" target="_blank" rel="noopener noreferrer" class="ab-md-link">remote diagram</a>');
  });

  it('caps deep recursion safely on deeply nested blockquotes and lists', () => {
    const deepQuote = `${'> '.repeat(30)}leaf`;
    const deepList = Array.from({ length: 20 }, (_, idx) => `${'  '.repeat(idx)}- item ${idx}`).join('\n');
    expect(() => renderMd(deepQuote)).not.toThrow();
    expect(() => renderMd(deepList)).not.toThrow();
    expect(renderMd(deepQuote)).toContain('leaf');
    expect(renderMd(deepList)).toContain('item 19');
  });

  it('keeps single backtick runs and multi-backtick spans intact', () => {
    const html = renderMd('Use `` `raw` `` and `config.json`.');
    expect(html).toContain('<code>`raw`</code>');
    expect(html).toContain('<code>config.json</code>');
  });
});
