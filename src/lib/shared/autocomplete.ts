export type Engine = "google" | "bing" | "youtube" | "amazon";
export const AMAZON_STORES: Record<string, { mid: string; host: string; name: string }> = {
  US: { mid: "ATVPDKIKX0DER", host: "completion.amazon.com", name: "Amazon.com (US)" }, GB: { mid: "A1F83G8C2ARO7P", host: "completion.amazon.co.uk", name: "Amazon.co.uk" }, DE: { mid: "A1PA6795UKMFR9", host: "completion.amazon.de", name: "Amazon.de" }, CA: { mid: "A2EUQ1WTGCTBG2", host: "completion.amazon.ca", name: "Amazon.ca" }, FR: { mid: "A13V1IB3VIYZZH", host: "completion.amazon.fr", name: "Amazon.fr" }, IT: { mid: "APJ6JRA9NG5V4", host: "completion.amazon.it", name: "Amazon.it" }, ES: { mid: "A1RKKUPIHCS9HS", host: "completion.amazon.es", name: "Amazon.es" }, IN: { mid: "A21TJRUUN4KGV", host: "completion.amazon.in", name: "Amazon.in" }, JP: { mid: "A1VC38T7YXB528", host: "completion.amazon.co.jp", name: "Amazon.co.jp" }, AU: { mid: "A39IBJ37TRP1C6", host: "completion.amazon.com.au", name: "Amazon.com.au" }, MX: { mid: "A1AM78C64UM0Y8", host: "completion.amazon.com.mx", name: "Amazon.com.mx" }, BR: { mid: "A2Q3Y263D00KWC", host: "completion.amazon.com.br", name: "Amazon.com.br" }, NL: { mid: "A1805IZSGTT6HS", host: "completion.amazon.nl", name: "Amazon.nl" }, AE: { mid: "A2VIGQ35RCS4UG", host: "completion.amazon.ae", name: "Amazon.ae" }, SG: { mid: "A19VAU5U5O7RUS", host: "completion.amazon.sg", name: "Amazon.sg" }, SA: { mid: "A17E79C6D8DWNP", host: "completion.amazon.sa", name: "Amazon.sa" }, SE: { mid: "A2NODRKZP88ZB9", host: "completion.amazon.se", name: "Amazon.se" }, PL: { mid: "A1C3SOZRARQ6R3", host: "completion.amazon.pl", name: "Amazon.pl" }, TR: { mid: "A33AVAJ2PDY3EV", host: "completion.amazon.com.tr", name: "Amazon.com.tr" }, EG: { mid: "ARBP9OOSHTCHU", host: "completion.amazon.eg", name: "Amazon.eg" } };

export const QUESTION_MODIFIERS = ["how", "how to", "how do", "how does", "how can", "how much", "how many", "how long", "how often", "what", "what is", "what are", "what does", "why", "why is", "why do", "when", "when to", "where", "where to", "who", "which", "can", "can you", "can i", "do", "does", "is", "are", "should", "should i", "will", "would", "best", "top", "cheap", "free", "near me", "online", "for beginners", "for sale", "price", "cost", "review", "reviews", "alternative", "alternatives", "vs", "versus", "or", "compared to", "like", "similar to", "with", "without", "for", "to", "near", "and", "in", "on", "at", "from", "about", "is it worth", "pros and cons", "benefits", "problems", "issues", "tips", "guide", "tutorial", "examples", "ideas", "checklist", "template", "meaning", "definition", "statistics", "trends"];

/** Expand a seed into the list of lookups. `*` marks wildcard slots. */
export function expandSeed(seed: string, o: { letters: boolean; questions: boolean }): string[] {
  const out = new Set<string>();
  const alpha = "abcdefghijklmnopqrstuvwxyz".split("");
  if (seed.includes("*")) {
    for (const ch of [...alpha, ..."0123456789".split("")]) out.add(seed.replace(/\*/g, ch).replace(/\s+/g, " ").trim());
    out.add(seed.replace(/\*/g, "").replace(/\s+/g, " ").trim());
    return Array.from(out);
  }
  out.add(seed);
  if (o.letters) for (const ch of alpha) { out.add(`${seed} ${ch}`); out.add(`${ch} ${seed}`); }
  if (o.questions) for (const m of QUESTION_MODIFIERS) { out.add(`${m} ${seed}`); out.add(`${seed} ${m}`); }
  return Array.from(out);
}

