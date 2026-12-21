// The changelog is Markdown: it must come out as the blocks it says, and
// nothing in it may become HTML or a script link.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { newerFirst, parseInline, parseMarkdown } from '../src/markdown';

describe('markdown', () => {
  test('headings, lists, paragraphs, quotes, code and rules', () => {
    const blocks = parseMarkdown('# Changelog\n\n## 0.9.0\n- one\n- two\n  more of two\n\n1. first\n2. second\n\nA paragraph\nover two lines.\n\n> quoted\n\n---\n\n```\ncode **not bold**\n```\n');
    assert.deepEqual(blocks.map((b) => b.t), ['heading', 'heading', 'list', 'list', 'p', 'quote', 'hr', 'code']);
    assert.deepEqual((blocks[1] as { level: number }).level, 2);
    const bullets = blocks[2] as { ordered: boolean; items: unknown[][] };
    assert.equal(bullets.ordered, false);
    assert.equal(bullets.items.length, 2);
    assert.deepEqual(bullets.items[1], [{ t: 'text', text: 'two more of two' }]);
    assert.equal((blocks[3] as { ordered: boolean }).ordered, true);
    assert.deepEqual(blocks[4], { t: 'p', inline: [{ t: 'text', text: 'A paragraph over two lines.' }] });
    assert.deepEqual(blocks[7], { t: 'code', text: 'code **not bold**' });
  });

  test('inline bold, italic, code and links', () => {
    assert.deepEqual(parseInline('a **b** *c* `d` [e](https://x.org/y)'), [
      { t: 'text', text: 'a ' },
      { t: 'strong', children: [{ t: 'text', text: 'b' }] },
      { t: 'text', text: ' ' },
      { t: 'em', children: [{ t: 'text', text: 'c' }] },
      { t: 'text', text: ' ' },
      { t: 'code', text: 'd' },
      { t: 'text', text: ' ' },
      { t: 'link', href: 'https://x.org/y', children: [{ t: 'text', text: 'e' }] },
    ]);
    assert.deepEqual(parseInline('snake_case_name and 2 * 3 * 4'), [{ t: 'text', text: 'snake_case_name and 2 * 3 * 4' }]);
    assert.deepEqual(parseInline('\\*not italic\\*'), [{ t: 'text', text: '*not italic*' }]);
  });

  test('only web links become links; markup is never HTML', () => {
    assert.equal(parseInline('[x](javascript:alert(1))').some((n) => n.t === 'link'), false);
    assert.deepEqual(parseInline('[x](javascript:void)'), [{ t: 'text', text: 'x' }]);
    assert.deepEqual(parseInline('<img src=x onerror=alert(1)>'), [{ t: 'text', text: '<img src=x onerror=alert(1)>' }]);
  });

  test('empty text is nothing', () => {
    assert.deepEqual(parseMarkdown(''), []);
    assert.deepEqual(parseMarkdown('\n\n  \n'), []);
  });

  test('versions sort as numbers, newest first', () => {
    assert.deepEqual(['0.7.1', '0.10.0', '0.8.0', 'v0.7.0', '1.0.0'].sort(newerFirst), ['1.0.0', '0.10.0', '0.8.0', '0.7.1', 'v0.7.0']);
  });
});
