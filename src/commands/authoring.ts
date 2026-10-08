// Commands that create or change ADRs: new, submit, status, worktree, checkout, renumber.

import * as fs from "node:fs";
import * as path from "node:path";
import {
  ADR_REF_RE,
  CLAIM_BRANCH_RE,
  FILENAME_RE,
  STATUSES,
  findAdr,
  loadAdrs,
  numbersInNames,
  type Adr,
} from "../adr.ts";
import { emit, type Args } from "../args.ts";
import { setFrontMatter, type FmValue } from "../frontmatter.ts";
import {
  addWorktree,
  branchDiffNames,
  branchMerged,
  listWorktrees,
  makeUpdateWorktree,
  nextNumber,
  publishedNumbers,
  remoteClaims,
  removeWorktree,
  resolveStore,
  shortDirName,
  statusPorcelain,
  sync,
  untrackedNames,
  type Store,
} from "../store.ts";
import { DEFAULT_TEMPLATE } from "../template.ts";
import { validateAdrs } from "../validate.ts";
import {
  AdrError,
  baseName,
  byNumber,
  exists,
  fmtId,
  git,
  gitOk,
  hasCommand,
  isDir,
  isFile,
  lines,
  listMarkdown,
  log,
  out,
  pad4,
  parseId,
  readText,
  replaceAllLiteral,
  run,
  slugify,
  splitCsv,
  today,
  writeText,
} from "../util.ts";

function renderTemplate(store: Store, title: string): string {
  for (const cand of [path.join(store.adrDir, "template.md"), path.join(store.root, ".adr-template.md")]) {
    if (isFile(cand)) return replaceAllLiteral(readText(cand), "{{title}}", title);
  }
  return replaceAllLiteral(DEFAULT_TEMPLATE, "{{title}}", title);
}

/** A front matter value for a list of ADR references: a scalar for one, a list for several. */
function refsValue(numbers: readonly number[]): FmValue {
  const sorted = [...new Set(numbers)].sort(byNumber);
  if (sorted.length === 0) return null;
  return sorted.length === 1 ? fmtId(sorted[0]!) : sorted.map(fmtId);
}

function markSuperseded(adrDir: string, adrs: readonly Adr[], oldNumber: number, newNumber: number): string {
  const old = findAdr(adrs, oldNumber);
  const p = path.join(adrDir, old.filename);
  const original = readText(p);
  const updated = setFrontMatter(original, {
    status: "superseded",
    "superseded-by": refsValue([...old.refs("superseded-by"), newNumber]),
    date: today(),
  });
  writeText(p, updated, original);
  return p;
}

export function cmdNew(args: Args): number {
  const store = resolveStore(args);
  const title = (args.title ?? []).join(" ").trim();
  if (!title) throw new AdrError("a title is required");
  if (args.number !== undefined && args.number < 1) throw new AdrError("--number must be 1 or more");
  if (args.noWorktree && store.mode === "shared-cache") {
    throw new AdrError(
      "--no-worktree would write into adrctl's private cache of the ADR repository. " +
        "Leave it out to get a proposal worktree, or run inside your own checkout (-C <path>).",
    );
  }
  sync(store, { force: true });
  const number = args.number ?? nextNumber(store);
  const name = `${pad4(number)}-${slugify(title)}`;
  let branch: string | null = null;
  let work = store.root;
  if (store.shared && !args.noWorktree) {
    if (!store.hasRemote()) {
      throw new AdrError(`${store.remoteRef} not found in ${store.root}; does the ADR repo have a '${store.branch}' branch?`);
    }
    branch = `adr/${name}`;
    // The slug already appears in the file name; keep the directory short.
    work = path.join(store.worktreeRoot(), shortDirName(name));
    addWorktree(store, work, ["--no-track", "-b", branch, work, store.remoteRef]);
  }
  try {
    return writeNewAdr(args, store, work, branch, number, name, title);
  } catch (err) {
    if (branch) removeWorktree(store, branch, work, true); // do not leave a half-created proposal behind
    throw err;
  }
}

function writeNewAdr(
  args: Args,
  store: Store,
  work: string,
  branch: string | null,
  number: number,
  name: string,
  title: string,
): number {
  const adrDir = path.join(work, store.dir);
  const file = path.join(adrDir, `${name}.md`);
  if (exists(file)) throw new AdrError(`${file} already exists`);
  const existing = loadAdrs(adrDir);
  const supersedes = splitCsv(args.supersedes).map(parseId);
  for (const n of supersedes) findAdr(existing, n); // must exist
  const repos = splitCsv(args.repos);
  const updates: Record<string, FmValue> = {
    number: String(number),
    status: "proposed",
    date: today(),
    "decision-makers": splitCsv(args.decisionMakers),
    tags: splitCsv(args.tags),
    repos: repos.length ? repos : ["*"],
    paths: splitCsv(args.paths),
    supersedes: supersedes.map(fmtId),
    related: splitCsv(args.related).map((x) => fmtId(parseId(x))),
  };
  writeText(file, setFrontMatter(renderTemplate(store, title), updates));
  const touched = [file, ...supersedes.map((n) => markSuperseded(adrDir, existing, n, number))];
  const data = {
    id: fmtId(number),
    file,
    worktree: work,
    branch,
    mode: store.mode,
    touched,
    next: branch ? `Fill in ${file}, then run: adrctl -C "${work}" submit` : `Fill in ${file} and commit it with your change.`,
  };
  emit(args, data, () => {
    out(`Created ${data.id}: ${file}`);
    if (branch) out(`Worktree: ${work} (branch ${branch})`);
    for (const t of touched.slice(1)) out(`Marked superseded: ${t}`);
    out(data.next);
  });
  return 0;
}

/** ADR files added on this branch (committed or not), relative to main: number -> file name. */
function addedNumbers(store: Store): Map<number, string> {
  const added = new Map<number, string>();
  if (!store.hasRemote()) return added;
  for (const name of [...branchDiffNames(store, "HEAD", { filter: "A", workingTree: true }), ...untrackedNames(store)]) {
    const m = FILENAME_RE.exec(baseName(name));
    if (m) added.set(Number.parseInt(m[1]!, 10), baseName(name));
  }
  return added;
}

/** File names under the ADR dir changed on this branch (committed, uncommitted or untracked). */
function branchChangedNames(store: Store): Set<string> {
  const names = [...untrackedNames(store)];
  if (store.hasRemote()) names.push(...branchDiffNames(store, "HEAD", { workingTree: true }));
  return new Set(names.map(baseName));
}

/**
 * Rename `target` to number `newN` and rewrite references to its old id: in every ADR
 * file, or only in the file names in `only` plus the renamed file. When another ADR
 * keeps the old number (a duplicate being resolved), references elsewhere are ambiguous
 * and left alone.
 */
export function renumberInTree(adrDir: string, target: Adr, newN: number, only: ReadonlySet<string> | null = null): string[] {
  const adrs = loadAdrs(adrDir);
  const oldN = target.number;
  if (adrs.some((a) => a.number === newN)) throw new AdrError(`${fmtId(newN)} already exists`);
  const duplicateRemains = adrs.some((a) => a.number === oldN && a.filename !== target.filename);
  const newPath = path.join(path.dirname(target.path), `${pad4(newN)}-${target.slug}.md`);
  if (gitOk(["ls-files", "--error-unmatch", "--", target.path], adrDir)) git(["mv", "--", target.path, newPath], adrDir);
  else fs.renameSync(target.path, newPath);
  const oldName = target.filename;
  const newName = baseName(newPath);
  const scope = duplicateRemains && only === null ? new Set<string>() : only;
  const changed = [newPath];
  for (const name of listMarkdown(adrDir)) {
    if (scope !== null && !scope.has(name) && name !== newName) continue;
    const p = path.join(adrDir, name);
    const original = readText(p);
    let updated = original.replace(ADR_REF_RE, (m0: string, g1: string) => (Number.parseInt(g1, 10) === oldN ? fmtId(newN) : m0));
    updated = replaceAllLiteral(updated, oldName, newName);
    if (name === newName && target.meta["number"] != null) updated = setFrontMatter(updated, { number: String(newN) });
    if (updated !== original) {
      writeText(p, updated, original);
      if (!changed.includes(p)) changed.push(p);
    }
  }
  if (duplicateRemains) {
    log(`adrctl: note: ${fmtId(oldN)} still exists (${adrs.find((a) => a.number === oldN && a.filename !== oldName)?.filename}); ` +
      `check references to ${fmtId(oldN)} in other ADRs by hand`);
  }
  return changed;
}

function prBody(adrs: readonly Adr[]): string {
  const body: string[] = [];
  for (const a of adrs) {
    body.push(`## ${a.id}: ${a.title}\n`);
    body.push(`- **Status:** ${a.status}`);
    if (a.lst("tags").length) body.push(`- **Tags:** ${a.lst("tags").join(", ")}`);
    body.push(`- **Scope:** repos ${a.repos.join(", ")}` + (a.paths.length ? `; paths ${a.paths.join(", ")}` : ""));
    if (a.lst("supersedes").length) body.push(`- **Supersedes:** ${a.lst("supersedes").join(", ")}`);
    if (a.lst("decision-makers").length) body.push(`- **Decision makers:** ${a.lst("decision-makers").join(", ")}`);
    const outcome = (a.section("Decision Outcome").split("\n### ")[0] ?? "").trim();
    if (outcome) body.push("\n" + lines(outcome).slice(0, 12).join("\n"));
    body.push("");
  }
  body.push(
    "## Review checklist",
    "",
    "- [ ] Problem statement and decision drivers are clear",
    "- [ ] Real alternatives were considered, with honest pros and cons",
    "- [ ] Confirmation rules are concrete enough for code review to check",
    "- [ ] Scope (`repos`, `paths`, `tags`) is right",
    "- [ ] Conflicts with existing ADRs are resolved or superseded",
    "- [ ] Status set to `accepted` (or `rejected`) by the decision makers before merge",
    "",
    "_Opened with adrctl._",
  );
  return body.join("\n");
}

const PUSH_URL_RE = /(https?:\/\/\S+\/(?:pull\/new|compare|merge_requests\/new)\S*)/;

export function cmdSubmit(args: Args): number {
  const store = resolveStore(args);
  if (store.mode !== "local") {
    throw new AdrError(
      "run submit inside an ADR worktree, e.g. `adrctl -C <worktree> submit` " +
        "(the path printed by `adrctl new`, `status`, `worktree` or `checkout`)",
    );
  }
  const root = store.root;
  if (!isDir(store.adrDir)) {
    throw new AdrError(`ADR directory '${store.dir}' not found in ${root}; check the dir setting (\`adrctl where\`)`);
  }
  let branch = git(["rev-parse", "--abbrev-ref", "HEAD"], root, false);
  if (!branch.startsWith("adr/")) {
    throw new AdrError(`current branch '${branch}' is not an adrctl branch (adr/...); commit and push it with git yourself`);
  }
  const push = !(args.noPush || store.offline);
  if (push) run(["git", "fetch", "--prune", "--quiet", "origin"], { cwd: root, check: false });
  // Published = pushed at least once. The remote branch may since have been deleted
  // (merged PR), but `push -u` left branch.<name>.remote behind. Never renumber then.
  const published =
    gitOk(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], root) ||
    Boolean(git(["config", "--get", `branch.${branch}.remote`], root, false));
  const renamed: [string, string][] = [];
  if (push && !published) {
    const added = addedNumbers(store);
    if (added.size) {
      const taken = new Set([...publishedNumbers(store), ...remoteClaims(store, branch)]);
      for (const num of [...added.keys()].sort(byNumber)) {
        if (!taken.has(num)) continue;
        const newN = Math.max(...taken, ...added.keys(), ...numbersInNames(listMarkdown(store.adrDir))) + 1;
        const target = findAdr(loadAdrs(store.adrDir), added.get(num)!);
        // Only rewrite references in files this branch touches: a reference elsewhere to
        // ADR-<num> means the other proposal that took the number.
        renumberInTree(store.adrDir, target, newN, branchChangedNames(store));
        taken.add(newN);
        renamed.push([fmtId(num), fmtId(newN)]);
        const m = CLAIM_BRANCH_RE.exec(branch);
        if (m && Number.parseInt(m[1]!, 10) === num) {
          const newBranch = `adr/${pad4(newN)}-` + branch.slice(m[0].length);
          git(["branch", "-m", newBranch], root);
          branch = newBranch;
        }
        log(`adrctl: ${fmtId(num)} was taken by someone else; renumbered to ${fmtId(newN)}`);
      }
    }
  }

  const adrs = loadAdrs(store.adrDir);
  const changed = statusPorcelain(root, store.dir);
  const touched = branchChangedNames(store);
  const errors = validateAdrs(adrs, store.adrDir, { only: touched }).filter(
    (i) => i.level === "error" && !i.message.includes("must be accepted before"),
  );
  if (errors.length) {
    for (const i of errors) log(`  error  ${i.file}: ${i.message}`);
    throw new AdrError("fix the validation errors above before submitting (see `adrctl validate`)");
  }
  const touchedAdrs = adrs.filter((a) => touched.has(a.filename));
  const alreadyMerged = published && branchMerged(store, branch);

  if (changed) {
    if (alreadyMerged) {
      log(`adrctl: note: ${branch} was already merged; these changes go out as a new pull request from the same branch`);
    }
    git(["add", "-A", "--", store.dir], root);
    let msg: string;
    if (args.message) msg = args.message;
    else if (touchedAdrs.length === 1) msg = `${touchedAdrs[0]!.id}: ${touchedAdrs[0]!.title} (${touchedAdrs[0]!.status})`;
    else msg = "Update ADRs: " + touchedAdrs.map((a) => a.id).join(", ");
    git(["commit", "--quiet", "-m", msg], root);
  } else if (alreadyMerged) {
    throw new AdrError(
      `${branch} is already merged into ${store.branch}; nothing to submit. ` +
        "Start follow-up changes with `adrctl worktree <name>` or `adrctl status`.",
    );
  } else if (!published && git(["rev-list", "--count", `${store.remoteRef}..HEAD`], root, false) === "0") {
    throw new AdrError("nothing to submit: no changes in this worktree");
  }

  const result = {
    branch,
    worktree: root,
    renumbered: renamed,
    pushed: false,
    offline: store.offline,
    pr: null as string | null,
    compare_url: null as string | null,
    adrs: touchedAdrs.map((a) => a.id),
  };
  if (push) {
    const pushed = run(["git", "push", "-u", "origin", branch], { cwd: root, check: false });
    if (pushed.status !== 0) throw new AdrError(`git push failed: ${pushed.stderr.trim()}`);
    result.pushed = true;
    result.compare_url = PUSH_URL_RE.exec(pushed.stderr + pushed.stdout)?.[1] ?? null;
    if (!args.noPr) {
      if (hasCommand("gh")) result.pr = openPullRequest(store, branch, touchedAdrs, args);
      else log("adrctl: gh CLI not found; open a pull request for the pushed branch manually");
    }
  }

  emit(args, result, () => {
    for (const [o, n] of renamed) out(`Renumbered ${o} -> ${n} (number already taken)`);
    out(`Branch ${branch} ` + (result.pushed ? "pushed" : `committed locally (not pushed${store.offline ? ": offline" : ""})`));
    if (result.pr) out(`Pull request: ${result.pr}`);
    else if (result.compare_url) out(`Open a pull request: ${result.compare_url}`);
  });
  return 0;
}

/** The open PR for `branch`, creating one if there is none. (`gh pr view` would also return closed/merged PRs.) */
function openPullRequest(store: Store, branch: string, adrs: readonly Adr[], args: Args): string | null {
  const root = store.root;
  const listed = run(["gh", "pr", "list", "--head", branch, "--state", "open", "--json", "url", "--jq", '.[0].url // ""'], {
    cwd: root,
    check: false,
  });
  if (listed.status === 0 && listed.stdout.trim()) return listed.stdout.trim();
  const title = adrs.length === 1 ? `${adrs[0]!.id}: ${adrs[0]!.title}` : "ADR update: " + adrs.map((a) => a.id).join(", ");
  const cmd = ["gh", "pr", "create", "--base", store.branch, "--head", branch, "--title", title, "--body", prBody(adrs)];
  if (args.draft) cmd.push("--draft");
  for (const r of splitCsv(args.reviewer)) cmd.push("--reviewer", r);
  const created = run(cmd, { cwd: root, check: false });
  if (created.status === 0) return lines(created.stdout.trim()).pop() ?? null;
  log(`adrctl: warning: gh pr create failed: ${created.stderr.trim()}`);
  log("adrctl: open the pull request manually from the pushed branch");
  return null;
}

export function cmdWorktree(args: Args): number {
  const store = resolveStore(args);
  if (!store.shared) throw new AdrError("worktree is for shared ADR repositories; edit the files in place here");
  sync(store, { force: true });
  const { work, branch } = makeUpdateWorktree(store, slugify((args.name ?? []).join(" ")));
  const adrDir = path.join(work, store.dir);
  const data = { worktree: work, branch, adr_dir: adrDir, next: `Edit files under ${adrDir}, then run: adrctl -C "${work}" submit` };
  emit(args, data, () => {
    out(`Worktree: ${work} (branch ${branch})`);
    out(data.next);
  });
  return 0;
}

/** Open (or find) a worktree for an existing proposal branch, e.g. one pushed from another machine. */
export function cmdCheckout(args: Args): number {
  const store = resolveStore(args);
  if (!store.shared) throw new AdrError("checkout works from a code repository connected to a shared ADR repository");
  sync(store, { force: true });
  const spec = (args.ref ?? "").trim();
  const remote = lines(git(["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/adr/"], store.root, false)).map((r) =>
    r.replace(/^origin\//, ""),
  );
  const local = lines(git(["for-each-ref", "--format=%(refname:short)", "refs/heads/adr/"], store.root, false));
  const all = [...new Set([...remote, ...local])].sort();
  let branch: string;
  if (spec.startsWith("adr/")) {
    if (!all.includes(spec)) throw new AdrError(`branch ${spec} not found on origin or locally; see \`adrctl pending\``);
    branch = spec;
  } else {
    const n = parseId(spec);
    const matches = all.filter((b) => Number.parseInt(/^adr\/(?:update-)?(\d{4,})-/.exec(b)?.[1] ?? "-1", 10) === n);
    if (matches.length === 0) throw new AdrError(`no adr/* branch found for ${fmtId(n)}; see \`adrctl pending\``);
    if (matches.length > 1) throw new AdrError(`several branches match ${fmtId(n)}: ${matches.join(", ")}; pass the branch name`);
    branch = matches[0]!;
  }
  const existing = listWorktrees(store).find((w) => w.branch === branch);
  let work: string;
  if (existing) {
    work = existing.worktree;
  } else {
    work = path.join(store.worktreeRoot(), shortDirName(branch.slice("adr/".length)));
    if (local.includes(branch)) addWorktree(store, work, [work, branch]);
    else addWorktree(store, work, ["--track", "-b", branch, work, `origin/${branch}`]);
  }
  const data = { worktree: work, branch, existing: Boolean(existing), next: `Edit under ${work}, then run: adrctl -C "${work}" submit` };
  emit(args, data, () => {
    out(`${existing ? "Existing worktree" : "Worktree"}: ${work} (branch ${branch})`);
    out(data.next);
  });
  return 0;
}

export function cmdStatus(args: Args): number {
  const store = resolveStore(args);
  const newStatus = (args.newStatus ?? "").toLowerCase();
  if (!(STATUSES as readonly string[]).includes(newStatus)) throw new AdrError(`status must be one of ${STATUSES.join(", ")}`);
  sync(store, { force: store.shared });
  const adrs = loadAdrs(store.adrDir);
  const target = findAdr(adrs, args.id ?? "");
  if (newStatus === "superseded") {
    if (!args.supersededBy) throw new AdrError("use --superseded-by ADR-XXXX when marking an ADR superseded");
    findAdr(adrs, args.supersededBy); // fail before creating any worktree
  }
  let work = store.root;
  let branch: string | null = null;
  if (store.shared) ({ work, branch } = makeUpdateWorktree(store, `${pad4(target.number)}-${newStatus}`));
  try {
    return applyStatus(args, store, work, branch, newStatus);
  } catch (err) {
    if (branch) removeWorktree(store, branch, work, true);
    throw err;
  }
}

function applyStatus(args: Args, store: Store, work: string, branch: string | null, newStatus: string): number {
  const adrs = loadAdrs(path.join(work, store.dir));
  const target = findAdr(adrs, args.id ?? "");
  const touched: string[] = [];
  const notes: string[] = [];
  const edit = (adr: Adr, updates: Record<string, FmValue>): void => {
    const original = readText(adr.path);
    writeText(adr.path, setFrontMatter(original, updates), original);
    if (!touched.includes(adr.path)) touched.push(adr.path);
  };

  const updates: Record<string, FmValue> = { status: newStatus, date: today() };
  if (args.decisionMakers?.length) {
    updates["decision-makers"] = [...new Set([...target.lst("decision-makers"), ...splitCsv(args.decisionMakers)])].sort();
  }
  if (newStatus === "superseded") {
    const newer = findAdr(adrs, args.supersededBy ?? "");
    updates["superseded-by"] = refsValue([...target.refs("superseded-by"), newer.number]);
    edit(target, updates);
    edit(newer, { supersedes: [...new Set([...newer.refs("supersedes"), target.number])].sort(byNumber).map(fmtId) });
  } else {
    if (target.lst("superseded-by").length) updates["superseded-by"] = null; // no longer superseded
    edit(target, updates);
  }
  if (newStatus === "rejected") {
    // A rejected proposal replaces nothing: restore the ADRs it would have superseded.
    for (const n of target.refs("supersedes")) {
      const old = adrs.find((a) => a.number === n);
      if (!old || !old.refs("superseded-by").includes(target.number)) continue;
      const remaining = old.refs("superseded-by").filter((x) => x !== target.number);
      const oldUpdates: Record<string, FmValue> = { "superseded-by": refsValue(remaining) };
      if (remaining.length === 0 && old.status === "superseded") {
        oldUpdates["status"] = "accepted";
        oldUpdates["date"] = today();
        notes.push(`Restored ${old.id} to accepted: the proposal that would have superseded it was rejected`);
      }
      edit(old, oldUpdates);
    }
  }
  const data = {
    id: target.id,
    status: newStatus,
    worktree: work,
    branch,
    touched,
    notes,
    next: branch
      ? `Review the change, then run: adrctl -C "${work}" submit`
      : "Commit the change (or run `adrctl submit` if this is an adrctl worktree).",
  };
  emit(args, data, () => {
    out(`${target.id} -> ${newStatus}: ${target.path}`);
    for (const t of touched.slice(1)) out(`Updated: ${t}`);
    for (const n of notes) out(n);
    if (branch) out(`Worktree: ${work} (branch ${branch})`);
    out(data.next);
  });
  return 0;
}

export function cmdRenumber(args: Args): number {
  const store = resolveStore(args);
  if (store.mode !== "local") {
    throw new AdrError("renumber edits files in place; run it inside an ADR worktree or the ADR repo (use -C)");
  }
  // Allocate against what others have pushed since our last fetch.
  if (!store.offline && store.hasOrigin()) run(["git", "fetch", "--prune", "--quiet", "origin"], { cwd: store.root, check: false });
  const target = findAdr(loadAdrs(store.adrDir), args.old ?? "");
  const newN = args.newNumber ? parseId(args.newNumber) : nextNumber(store);
  const changed = renumberInTree(store.adrDir, target, newN);
  const data = { old: target.id, new: fmtId(newN), file: target.filename, changed };
  emit(args, data, () => {
    out(`Renumbered ${data.old} (${data.file}) -> ${data.new}`);
    for (const c of changed) out(`  ${c}`);
  });
  return 0;
}
