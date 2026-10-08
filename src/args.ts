/** Parsed command line. Common options apply to every command; the rest are per command. */
export interface Args {
  command: string;
  // common options
  chdir?: string;
  repo?: string;
  path?: string;
  dir?: string;
  branch?: string;
  project?: string;
  offline: boolean;
  refresh: boolean;
  json: boolean;
  // command options and positionals
  check?: boolean;
  status?: string[];
  tag?: string[];
  ids?: string[];
  query?: string[];
  limit?: number;
  files?: string[];
  diff?: string;
  includeProposed?: boolean;
  noGlobal?: boolean;
  format?: string;
  title?: string[];
  tags?: string[];
  repos?: string[];
  paths?: string[];
  supersedes?: string[];
  related?: string[];
  decisionMakers?: string[];
  number?: number;
  noWorktree?: boolean;
  message?: string;
  draft?: boolean;
  reviewer?: string[];
  noPr?: boolean;
  noPush?: boolean;
  id?: string;
  newStatus?: string;
  supersededBy?: string;
  name?: string[];
  strict?: boolean;
  output?: string;
  old?: string;
  newNumber?: string;
  dryRun?: boolean;
  repoUrl?: string;
  force?: boolean;
  target?: string;
  ref?: string;
  requireDecided?: boolean;
  // export / import / agents
  source?: string;
  packPath?: string;
  select?: string[];
  list?: boolean;
  baseUrl?: string;
  repoName?: string;
  adrsCompat?: boolean;
  file?: string[];
  nested?: boolean;
  max?: number;
}

export function emit(args: Args, data: unknown, text: () => void): void {
  if (args.json) process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  else text();
}
