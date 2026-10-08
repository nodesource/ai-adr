// Generated blocks inside hand-maintained Markdown files (the ADR index in a README, the
// decisions block in AGENTS.md/CLAUDE.md), delimited by start/end marker comments.

import { AdrError } from "./util.ts";

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/**
 * Replace the marked block in `original`, or append it (after `heading` when the file
 * exists, or as a new file starting with `newFile`). Never guesses where a damaged block
 * ends: a missing or doubled marker is an error, since guessing could delete hand-written
 * text.
 */
export function upsertBlock(
  original: string,
  block: string,
  markers: { start: string; end: string },
  opts: { file: string; heading?: string; newFile: string },
): string {
  const starts = count(original, markers.start);
  const ends = count(original, markers.end);
  if (starts === 1 && ends === 1 && original.indexOf(markers.start) < original.indexOf(markers.end)) {
    const start = original.indexOf(markers.start);
    const end = original.indexOf(markers.end);
    return original.slice(0, start) + block + original.slice(end + markers.end.length);
  }
  if (starts === 0 && ends === 0) {
    if (!original) return opts.newFile + block + "\n";
    return original.replace(/\n+$/, "") + "\n\n" + (opts.heading ? opts.heading + "\n\n" : "") + block + "\n";
  }
  throw new AdrError(
    `${opts.file} has ${starts} '${markers.start}' and ${ends} '${markers.end}' marker(s); ` +
      "restore exactly one pair (start before end) and run the command again",
  );
}

export function sameText(a: string, b: string): boolean {
  return a.split("\r\n").join("\n") === b.split("\r\n").join("\n");
}
