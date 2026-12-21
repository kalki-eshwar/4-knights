// Release notes are small Markdown files (headings, bullets, **bold**), one
// per version in release-notes/. This reads them for display and puts
// versions in order. Nothing here needs the page.

export type NoteBlock = { kind: 'heading' | 'bullet' | 'text'; text: string };

/** The notes as blocks: `## Heading`, `- bullet` and plain paragraphs. */
export function parseNotes(markdown: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const raw of markdown.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (heading) blocks.push({ kind: 'heading', text: heading[1] });
    else if (bullet) blocks.push({ kind: 'bullet', text: bullet[1] });
    else blocks.push({ kind: 'text', text: line });
  }
  return blocks;
}

/** A line cut into plain and **bold** pieces. */
export function inlinePieces(text: string): { bold: boolean; text: string }[] {
  return text
    .split('**')
    .map((piece, i) => ({ bold: i % 2 === 1, text: piece }))
    .filter((p) => p.text !== '');
}

/** Orders version numbers such as 0.7.1 and 0.10.0, newest first when used with `sort`. */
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
