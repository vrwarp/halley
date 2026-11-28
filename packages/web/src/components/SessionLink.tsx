import type { MouseEvent, ReactNode } from 'react';
import { editorUrl } from '../lib/app-route.js';

/**
 * A real link to a draft (`/?session=ID`): plain clicks open it in-app, while middle/Ctrl/Cmd-click,
 * "Open in new tab" and "Copy link" behave like any other link.
 */
export function SessionLink({
  sessionId,
  onOpen,
  className,
  children,
}: {
  sessionId: string;
  onOpen: () => void;
  className?: string;
  children: ReactNode;
}) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen();
  };
  return (
    <a href={editorUrl(sessionId)} onClick={onClick} className={className}>
      {children}
    </a>
  );
}
