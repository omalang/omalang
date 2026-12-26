/**
 * Build switch for grammar in lessons.
 *
 * Off in every build unless it is built with NEXT_PUBLIC_POLKU_WOVEN_GRAMMAR=1.
 * With it off the grammar player is the one learners have today: one opening
 * explanation, then the exercises. With it on a grammar lesson plays as bites
 * (grammarBite.ts). NEXT_PUBLIC_* values are inlined at build time, so no URL,
 * query or stored value can turn it on.
 */
export function wovenGrammarEnabled(): boolean {
  return process.env.NEXT_PUBLIC_POLKU_WOVEN_GRAMMAR === "1";
}
