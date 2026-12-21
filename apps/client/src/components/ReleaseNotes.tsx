// Release notes as text on the page.

import { inlinePieces, parseNotes } from '../notesText';

function Inline({ text }: { text: string }) {
  return (
    <>
      {inlinePieces(text).map((p, i) => (p.bold ? <strong key={i}>{p.text}</strong> : <span key={i}>{p.text}</span>))}
    </>
  );
}

export function ReleaseNotes({ markdown }: { markdown: string }) {
  const blocks = parseNotes(markdown);
  const out: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length) {
      const items = bullets;
      out.push(
        <ul key={`l${out.length}`}>
          {items.map((t, i) => (
            <li key={i}>
              <Inline text={t} />
            </li>
          ))}
        </ul>,
      );
      bullets = [];
    }
  };
  for (const b of blocks) {
    if (b.kind === 'bullet') {
      bullets.push(b.text);
      continue;
    }
    flush();
    out.push(b.kind === 'heading' ? <h4 key={`h${out.length}`}>{b.text}</h4> : <p key={`p${out.length}`}><Inline text={b.text} /></p>);
  }
  flush();
  return <div className="release-notes">{out}</div>;
}
