import { useRef } from "react";
import { useKaonaHighlight } from "../core/useKaonaKit";

/**
 * Kaona Kit 1.2.0 highlight (s15·s1): the marker passes over the words found.
 * The span gets a new React key for every query, so the <mark>s the kit adds
 * are thrown away with it and React never updates a split text node.
 */
export function HighlightText({ text, query, className }: { text: string; query: string; className?: string }) {
  return <HighlightSpan key={`${query}\u0000${text}`} text={text} query={query} className={className} />;
}

function HighlightSpan({ text, query, className }: { text: string; query: string; className?: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useKaonaHighlight(ref, query);
  return (
    <span ref={ref} className={className}>
      {text}
    </span>
  );
}
