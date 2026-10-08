import type { Adr } from "./adr.ts";

const STOPWORDS: ReadonlySet<string> = new Set(
  `a an and are as at be by for from how in into is it of on or should that the this to use
using we what when which with our your do does can will`.split(/\s+/),
);

export function tokens(text: string): string[] {
  return [...text.toLowerCase().matchAll(/[a-z0-9][a-z0-9+#._-]*/g)]
    .map((m) => m[0])
    .filter((t) => !STOPWORDS.has(t) && t.length > 1);
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

export function scoreAdr(adr: Adr, queryTokens: readonly string[], phrase: string): { score: number; snippet: string } {
  const title = adr.title.toLowerCase();
  const tags = adr.lst("tags").map((t) => t.toLowerCase());
  const outcome = adr.section("Decision Outcome").toLowerCase();
  const body = adr.body.toLowerCase();
  let score = 0;
  for (const tok of queryTokens) {
    if (title.includes(tok)) score += 5;
    if (tags.some((t) => t === tok || t.includes(tok))) score += 4;
    if (outcome.includes(tok)) score += 2;
    score += Math.min(countOccurrences(body, tok), 5) * 0.5;
  }
  if (phrase && queryTokens.length > 1 && body.includes(phrase)) score += 5;
  let snippet = "";
  for (const line of adr.body.split("\n")) {
    const low = line.toLowerCase();
    if (line.trim() && !line.startsWith("#") && queryTokens.some((tok) => low.includes(tok))) {
      snippet = line.trim().slice(0, 200);
      break;
    }
  }
  return { score, snippet };
}
