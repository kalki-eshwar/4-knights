// A small, safe Markdown reader for the changelog and release notes: headings,
// paragraphs, bullet and numbered lists, block quotes, code blocks, rules,
// and in a line **bold**, *italic*, `code` and [links](https://…). Nothing is
// ever taken as HTML; only web links (http, https) become links.

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'strong'; children: Inline[] }
  | { t: 'em'; children: Inline[] }
  | { t: 'code'; text: string }
  | { t: 'link'; href: string; children: Inline[] };

export type Block =
  | { t: 'heading'; level: number; inline: Inline[] }
  | { t: 'p'; inline: Inline[] }
  | { t: 'list'; ordered: boolean; items: Inline[][] }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'code'; text: string }
  | { t: 'hr' };

const LINK = /^\[([^\]]+)\]\(([^)\s]+)\)/;

/** The inline formatting of one line of text. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = '';
  const flush = () => {
    if (plain) out.push({ t: 'text', text: plain });
    plain = '';
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    let m: RegExpExecArray | null;
    if (text[i] === '\\' && i + 1 < text.length && /[\\`*_[\]()#-]/.test(text[i + 1])) {
      plain += text[i + 1];
      i += 2;
    } else if (rest.startsWith('`') && (m = /^`([^`]+)`/.exec(rest))) {
      flush();
      out.push({ t: 'code', text: m[1] });
      i += m[0].length;
    } else if (rest.startsWith('**') && (m = /^\*\*(?=\S)(.+?)(?<=\S)\*\*/.exec(rest))) {
      flush();
      out.push({ t: 'strong', children: parseInline(m[1]) });
      i += m[0].length;
    } else if ((rest.startsWith('*') || rest.startsWith('_')) && (m = /^([*_])(?=[^\s*_])(.+?)(?<=[^\s*_])\1/.exec(rest)) && (text[i] === '*' || i === 0 || /\W/.test(text[i - 1]))) {
      flush();
      out.push({ t: 'em', children: parseInline(m[2]) });
      i += m[0].length;
    } else if (rest.startsWith('[') && (m = LINK.exec(rest))) {
      flush();
      const href = m[2];
      if (/^https?:\/\//i.test(href)) out.push({ t: 'link', href, children: parseInline(m[1]) });
      else out.push({ t: 'text', text: m[1] });
      i += m[0].length;
    } else {
      plain += text[i];
      i++;
    }
  }
  flush();
  return out;
}

/** The blocks of a Markdown text. */
export function parseMarkdown(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const isBlank = (l: string) => l.trim() === '';
  const bullet = (l: string) => /^\s{0,3}[-*+]\s+/.test(l);
  const numbered = (l: string) => /^\s{0,3}\d+[.)]\s+/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }
    const fence = /^\s{0,3}(```|~~~)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      blocks.push({ t: 'code', text: body.join('\n') });
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({ t: 'heading', level: heading[1].length, inline: parseInline(heading[2]) });
      i++;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
      blocks.push({ t: 'quote', blocks: parseMarkdown(body.join('\n')) });
      continue;
    }
    if (bullet(line) || numbered(line)) {
      const ordered = numbered(line);
      const items: Inline[][] = [];
      const marker = ordered ? numbered : bullet;
      while (i < lines.length && !isBlank(lines[i]) && marker(lines[i])) {
        let item = lines[i].replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/, '');
        i++;
        // A line indented under the item continues it.
        while (i < lines.length && !isBlank(lines[i]) && /^\s{2,}\S/.test(lines[i]) && !marker(lines[i])) item += ' ' + lines[i++].trim();
        items.push(parseInline(item));
      }
      blocks.push({ t: 'list', ordered, items });
      continue;
    }
    // A paragraph runs until a blank line or the start of another block.
    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]) && !/^\s{0,3}(#{1,6}\s|```|~~~|>)/.test(lines[i]) && !bullet(lines[i]) && !numbered(lines[i])) para.push(lines[i++].trim());
    if (para.length === 0) {
      para.push(lines[i++].trim());
    }
    blocks.push({ t: 'p', inline: parseInline(para.join(' ')) });
  }
  return blocks;
}

/** Orders version numbers such as 0.7.1 and 0.10.0; with `sort`, newest first. */
export function newerFirst(a: string, b: string): number {
  const nums = (v: string) => v.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = nums(a);
  const y = nums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? 0) - (x[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
