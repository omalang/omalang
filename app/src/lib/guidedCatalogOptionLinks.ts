type SourceToken = { display_surface: string; card_id?: string };
type Slice = { display_text: string; tokens: SourceToken[] };
type Edge = { start: number; end: number; token: number };
type Link = [label: string, cardId: string];
const words = (label: string) => label.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const key = (word: string) => word.normalize("NFC").toLocaleLowerCase();

export function guidedCatalogOptionLinks() {
  const candidates = new Map<string, string | null>();
  const options: { label: string; card_id?: string; required: Link[] }[] = [];
  function record(word: string, cardId?: string) {
    const surface = key(word), prior = candidates.get(surface);
    candidates.set(surface, prior === undefined || prior === cardId ? cardId ?? null : null);
  }
  function observe(token: SourceToken) {
    if (words(token.display_surface)[0] === token.display_surface) record(token.display_surface, token.card_id);
  }
  function option(label: string, tokens?: readonly SourceToken[]) {
    const card_id = tokens?.length === 1 && tokens[0].display_surface === label ? tokens[0].card_id : undefined;
    const required: Link[] = tokens?.flatMap((t) => t.card_id ? [[t.display_surface, t.card_id]] : []) ?? [];
    for (const t of tokens ?? [{ display_surface: label }]) {
      for (const word of words(t.display_surface)) record(word, word === t.display_surface ? t.card_id : undefined);
    }
    options.push({ label, card_id, required });
    return { label, card_id };
  }
  function span(line: Slice, first: Edge, last: Edge, displayed?: string) {
    const source = line.display_text.slice(first.start, last.end), label = displayed ?? source;
    return option(label, source === label ? line.tokens.slice(first.token, last.token + 1) : undefined);
  }
  function finish() {
    // The renderer prepends the direct link, then resolves Unicode word runs
    // through card_links. This table has one NFC/case-folded key per word.
    const table = Object.fromEntries([...candidates].flatMap(([word, card]) => card === null ? [] : [[word, [card]]]));
    for (const { label, card_id, required } of options) {
      const resolved: Link[] = card_id ? [[label, card_id]] : [];
      for (const word of words(label)) {
        if (word in Object.prototype && !Object.hasOwn(table, word)) return null;
        const surface = key(word), id = Object.hasOwn(table, surface) ? table[surface][0] : undefined;
        if (id && (word !== label || id !== card_id)) resolved.push([word, id]);
      }
      if (required.length !== resolved.length || required.some(([label, id], i) => label !== resolved[i][0] || id !== resolved[i][1])) return null;
    }
    return table;
  }
  return { observe, option, span, finish };
}
