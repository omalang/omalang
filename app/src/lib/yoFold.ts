/**
 * Russian ё = е: ё and е compare as the same letter in answers and
 * matching. Compare-time only: stored and shown text keeps its ё. Folds precomposed ё/Ё and decomposed е/Е + U+0308.
 */
const YO_RE = /[ёЁ]|[еЕ]\u0308/gu;

export function foldYo(value: string): string {
  return value.includes("ё") || value.includes("Ё") || value.includes("\u0308")
    ? value.replace(YO_RE, (match) => (match[0] === "ё" || match[0] === "е" ? "е" : "Е"))
    : value;
}
