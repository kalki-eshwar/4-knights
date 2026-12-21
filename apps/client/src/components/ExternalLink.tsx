// A link to a web page. In the desktop and phone apps the page opens in the
// browser (a webview does nothing with a link that wants a new window); in
// a browser it opens in a new tab.

import type { AnchorHTMLAttributes } from 'react';
import { inNativeApp } from '../api';

export function ExternalLink({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      {...rest}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || !inNativeApp) return;
        e.preventDefault();
        void import('@tauri-apps/plugin-opener').then((m) => m.openUrl(href)).catch(() => undefined);
      }}
    />
  );
}
