// Markdown as elements on the page (see markdown.ts for what it understands).

import type { ReactNode } from 'react';
import { ExternalLink } from './ExternalLink';
import { type Block, type Inline, parseMarkdown } from '../markdown';

function inline(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return <span key={i}>{n.text}</span>;
      case 'strong':
        return <strong key={i}>{inline(n.children)}</strong>;
      case 'em':
        return <em key={i}>{inline(n.children)}</em>;
      case 'code':
        return <code key={i}>{n.text}</code>;
      case 'link':
        return (
          <ExternalLink key={i} href={n.href}>
            {inline(n.children)}
          </ExternalLink>
        );
    }
  });
}

function blocks(list: Block[]): ReactNode {
  return list.map((b, i) => {
    switch (b.t) {
      case 'heading': {
        const Tag = `h${Math.min(6, b.level + 1)}` as 'h2';
        return <Tag key={i}>{inline(b.inline)}</Tag>;
      }
      case 'p':
        return <p key={i}>{inline(b.inline)}</p>;
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return (
          <Tag key={i}>
            {b.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </Tag>
        );
      }
      case 'quote':
        return <blockquote key={i}>{blocks(b.blocks)}</blockquote>;
      case 'code':
        return (
          <pre key={i}>
            <code>{b.text}</code>
          </pre>
        );
      case 'hr':
        return <hr key={i} />;
    }
  });
}

export function Markdown({ text }: { text: string }) {
  return <div className="markdown">{blocks(parseMarkdown(text))}</div>;
}
