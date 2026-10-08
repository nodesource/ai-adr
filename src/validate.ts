import {
  Adr,
  DATE_RE,
  FILENAME_RE,
  KNOWN_FIELDS,
  LIST_FIELDS,
  REQUIRED_SECTIONS,
  STATUSES,
} from "./adr.ts";
import { globProblem } from "./glob.ts";
import { AdrError, byNumber, fmtId, listMarkdown, parseId, today } from "./util.ts";

export interface Issue {
  level: "error" | "warning";
  file: string;
  message: string;
}

export interface ValidateOptions {
  /** Treat quality warnings as errors. */
  strict?: boolean;
  /** Limit per-file checks to these file names. */
  only?: ReadonlySet<string> | null;
  /** Error on any checked ADR whose status is still `proposed` (the PR merge gate). */
  requireDecided?: boolean;
}

/** Check ADRs for format and consistency problems. */
export function validateAdrs(adrs: readonly Adr[], adrDir: string, opts: ValidateOptions = {}): Issue[] {
  const strict = opts.strict ?? false;
  const only = opts.only ?? null;
  const issues: Issue[] = [];
  const byNum = new Map<number, Adr[]>();
  for (const a of adrs) {
    const group = byNum.get(a.number) ?? [];
    group.push(a);
    byNum.set(a.number, group);
  }

  const add = (level: Issue["level"], adrOrName: Adr | string, message: string): void => {
    const file = typeof adrOrName === "string" ? adrOrName : adrOrName.filename;
    if (only !== null && !only.has(file)) return;
    issues.push({ level, file, message });
  };
  const soft = (adr: Adr, message: string): void => add(strict ? "error" : "warning", adr, message);

  for (const name of listMarkdown(adrDir)) {
    if (/^\d/.test(name) && !FILENAME_RE.test(name)) {
      add("error", name, "looks like an ADR but is not named NNNN-lowercase-title.md");
    }
  }

  for (const num of [...byNum.keys()].sort(byNumber)) {
    const group = byNum.get(num)!;
    if (group.length > 1) {
      const names = group.map((a) => a.filename).join(", ");
      for (const a of group) {
        add("error", a, `duplicate number ${fmtId(num)} (${names}); fix with \`adrctl renumber <file name>\``);
      }
    }
  }

  for (const a of adrs) {
    for (const p of a.problems) add("error", a, p);
    if (!a.title) add("error", a, "missing '# Title' heading");
    const status = a.status;
    if (Array.isArray(a.meta["status"])) add("error", a, "'status' must be a single value, not a list");
    else if (!status) add("error", a, "missing 'status' in front matter");
    else if (!(STATUSES as readonly string[]).includes(status)) {
      add("error", a, `invalid status '${status}' (expected one of ${STATUSES.join(", ")})`);
    }
    if (opts.requireDecided && status === "proposed") {
      add(
        "error",
        a,
        "still 'proposed': the decision makers set it to accepted or rejected before merge " +
          "(or label the PR publish-proposed to share it undecided)",
      );
    }
    for (const key of ["repos", "paths"]) {
      for (const pattern of a.lst(key)) {
        const problem = globProblem(pattern);
        if (problem) soft(a, `'${key}': ${problem}; it is matched literally`);
      }
    }
    const date = String(a.meta["date"] ?? "");
    if (!date) add("error", a, "missing 'date' in front matter");
    else if (!DATE_RE.test(date)) add("error", a, `date '${date}' is not YYYY-MM-DD`);
    const declared = a.meta["number"];
    if (declared != null && declared !== "") {
      if (Array.isArray(declared) || !/^\d+$/.test(declared)) {
        add("error", a, `'number' must be a whole number, not '${String(declared)}'`);
      } else if (Number.parseInt(declared, 10) !== a.number) {
        add("error", a, `front matter number ${declared} does not match the file name (${fmtId(a.number)})`);
      }
    }
    const reviewBy = String(a.meta["review-by"] ?? "");
    if (reviewBy && DATE_RE.test(reviewBy) && reviewBy < today() && status === "accepted") {
      add("warning", a, `review-by date ${reviewBy} has passed; revisit this decision`);
    }
    for (const key of LIST_FIELDS) {
      const value = a.meta[key];
      if (value != null && value !== "" && !Array.isArray(value)) {
        soft(a, `'${key}' should be a list, e.g. ${key}: [${value}]`);
      }
    }
    for (const key of Object.keys(a.meta)) {
      if (!KNOWN_FIELDS.has(key)) add("warning", a, `unknown front matter field '${key}'`);
    }
    for (const sec of REQUIRED_SECTIONS) {
      if (!a.section(sec).trim()) add("error", a, `missing or empty section '## ${sec}'`);
    }
    if (!a.sections.has("Considered Options")) add("warning", a, "no '## Considered Options' section");
    if (status === "accepted") {
      if (!a.section("Confirmation").replace(/<!--[\s\S]*?-->/g, "").trim()) {
        soft(a, "accepted ADR has no '### Confirmation' rules; reviewers cannot check compliance");
      }
      if (a.lst("decision-makers").length === 0) soft(a, "accepted ADR has no decision-makers");
    }
    if ((status === "accepted" || status === "rejected") && a.body.includes("<!--")) {
      soft(a, "template placeholder comments (<!-- ... -->) are still present");
    }

    for (const key of ["supersedes", "superseded-by", "related"]) {
      for (const ref of a.lst(key)) {
        let n: number;
        try {
          n = parseId(ref);
        } catch (err) {
          if (!(err instanceof AdrError)) throw err;
          add("error", a, `'${key}' has an invalid reference '${ref}'`);
          continue;
        }
        if (!byNum.has(n)) add("error", a, `'${key}' references ${fmtId(n)}, which does not exist`);
        else if (n === a.number) add("error", a, `'${key}' references itself`);
      }
    }

    const supBy = a.refs("superseded-by");
    if (status === "superseded" && supBy.length === 0) {
      add("error", a, "status is superseded but 'superseded-by' is empty");
    }
    if (supBy.length && status !== "superseded") {
      add("error", a, `'superseded-by' is set but status is '${status}', not superseded`);
    }
    for (const n of supBy) {
      for (const other of byNum.get(n) ?? []) {
        if (!other.refs("supersedes").includes(a.number)) {
          add("error", a, `superseded by ${other.id}, but ${other.id} does not list ${a.id} in 'supersedes'`);
        }
        // The replacement must have been decided. Once accepted it may itself be
        // superseded or deprecated later; that does not revive this ADR.
        if (other.status === "proposed" || !other.status) {
          add(
            "error",
            a,
            `superseded by ${other.id}, which is ${other.status || "unset"}; ` +
              `${other.id} must be accepted before this supersession can merge`,
          );
        } else if (other.status === "rejected") {
          add(
            "error",
            a,
            `superseded by ${other.id}, which was rejected; restore ${a.id} ` +
              `(\`adrctl status ${a.id} accepted\`) or name another replacement`,
          );
        }
      }
    }
    for (const n of a.refs("supersedes")) {
      for (const old of byNum.get(n) ?? []) {
        if (!old.refs("superseded-by").includes(a.number) && a.status === "accepted") {
          add("error", a, `supersedes ${old.id}, but ${old.id} is not marked superseded-by ${a.id}`);
        }
      }
    }
  }
  return issues;
}
