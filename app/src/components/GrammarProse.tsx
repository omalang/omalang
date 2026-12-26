import { Fragment, type ReactNode } from "react";

export type InlineMarkdownToken =
  | { kind: "text"; value: string }
  | { kind: "emphasis"; value: string }
  | { kind: "strong"; value: string };

const INLINE_PATTERN = /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;

export function parseInlineMarkdown(text: string): InlineMarkdownToken[] {
  const tokens: InlineMarkdownToken[] = [];
  let cursor = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) tokens.push({ kind: "text", value: text.slice(cursor, index) });
    if (match[1] !== undefined) {
      tokens.push({ kind: "strong", value: match[1] });
    } else {
      tokens.push({ kind: "emphasis", value: match[2] });
    }
    cursor = index + match[0].length;
  }
  if (cursor < text.length) tokens.push({ kind: "text", value: text.slice(cursor) });
  return tokens;
}

export function GrammarProse({ text, renderToken }: {
  text: string;
  renderToken?: (text: string, key: string) => ReactNode;
}): ReactNode {
  return (
    <>
      {parseInlineMarkdown(text).map((token, index) => {
        const children = renderToken ? renderToken(token.value, `${token.kind}-${index}`) : token.value;
        return (
          <Fragment key={`${token.kind}-${index}`}>
            {token.kind === "emphasis" ? <em>{children}</em> : token.kind === "strong" ? <strong>{children}</strong> : children}
          </Fragment>
        );
      })}
    </>
  );
}
