export interface LiveInfo {
  pid: number;
  status: 'busy' | 'idle' | string;
  name?: string;
  entrypoint?: string;
  statusUpdatedAt?: number;
  /** Background shells, subagents and workflows it started that are still running. */
  background?: number;
}

export interface Session {
  id: string;
  title: string | null;
  cwd?: string;
  branch?: string;
  model?: string;
  entrypoint?: string;
  startedAt?: number;
  lastActivity: number;
  lastRole?: 'user' | 'assistant' | 'tool';
  lastAssistant?: string;
  lastUser?: string;
  /** The snapshot left lastUser/lastAssistant out (not the session on show); GET /api/session/text has them. */
  textOmitted?: boolean;
  lastTool?: string;
  pr?: { number: number; url: string };
  sizeBytes: number;
  live: LiveInfo | null;
  /** Loose sessions only: the removed worktree's folder name, and whether that folder is still on disk. */
  worktreeName?: string;
  folderExists?: boolean;
}

export interface GitStatus {
  missing?: boolean;
  /** Uncommitted files (incl. untracked). */
  dirty: number;
  /** Commits on HEAD not contained in trunk. */
  unmerged: number;
  trunk: string | null;
  /** The ref the work session's plan measures against (its base, falling back to trunk). */
  baseRef?: string | null;
  /** Commits on baseRef not on HEAD, vs local refs as of the last fetch; null: baseRef didn't resolve. */
  behindBase?: number | null;
  /** The branch's upstream, for push-ness; null when none is set. */
  upstream?: { exists: boolean; ahead: number; behind: number } | null;
  lastCommitAt: number | null;
  lastCommitSubject: string | null;
}

export interface Worktree {
  path: string;
  name: string;
  head: string;
  branch: string | null;
  detached: boolean;
  isMain: boolean;
  prunable: boolean;
  git: GitStatus;
  /** The open GitHub PR from this branch (linked projects only). */
  pr?: PullRequest | null;
  /** Its port block, once Gyro has run something here (see server/ports.mjs). */
  ports?: PortBlock | null;
  sessions: Session[];
  lastActivity: number;
  /** Its work session (the persistent unit of work; null for main/detached/prunable worktrees). */
  work?: WorkView | null;
  /**
   * A Gyro session: an active work session Gyro created owns this worktree. Worktrees made outside Gyro
   * (and the main checkout) aren't. A Gyro session whose folder is gone still has a row, with git.missing.
   */
  gyro?: boolean;
}

/** A worktree's work session, with its live plan and the latest macro run. */
export interface WorkView {
  session: WorkSession;
  /** Recomputed from git/gh every snapshot, never stored; null while the server can't evaluate. */
  plan: WorkPlan | null;
  macro: WorkMacro | null;
}

/** The persistent unit of work owning a worktree, branch, base, issue, PR and conversations. */
export interface WorkSession {
  path: string;
  repo: string;
  branch: string;
  base: string;
  entryId: string | null;
  issue: number | null;
  /** PR number once one exists; kept after merge/close (open PRs also appear as `Worktree.pr`). */
  pr: number | null;
  /** Claude conversation ids seen in this worktree (newest first, capped). */
  conversations: string[];
  status: 'active' | 'done';
  origin: 'wizard' | 'backfill';
  createdAt: number;
  updatedAt: number;
}

export type WorkStepKey = 'commit' | 'sync' | 'push' | 'pr' | 'merge' | 'teardown' | 'archive';
export type WorkStage = 'setup' | 'working' | 'ready-to-ship' | 'in-review' | 'ready-to-land' | 'landing' | 'done';

export interface WorkStep {
  key: WorkStepKey;
  label: string;
  status: 'done' | 'pending' | 'blocked' | 'skipped';
  /** A few words for the track's narrow column ("3 files", "2 behind", "#24"). */
  short: string;
  /** The full sentence, for the tooltip; null when the short one says it all. */
  detail: string | null;
}

export interface WorkPlan {
  steps: WorkStep[];
  stage: WorkStage;
  badges: 'blocked'[];
  /** Why the `blocked` badge is there (a dead end needing a human), else null. */
  blockedReason: string | null;
}

/** A question the integration review asks the user, when the right fix depends on what they meant. */
export interface ReviewQuestion {
  id: string;
  question: string;
  /** Why it matters: the base's change and the branch's code involved. */
  context: string;
  /** Likely answers, to pick from or edit. */
  options: string[];
}

/**
 * The semantic check after a rebase: what the base's incoming changes mean for this branch's work.
 * While its run waits, `questions` are what it needs answered; afterwards, what it found and did.
 */
export interface IntegrationReview {
  summary: string;
  fixes: { what: string; files: string[] }[];
  concerns: string[];
  questions: ReviewQuestion[];
  /** Questions from earlier rounds, with the user's answers ('' when left to Claude). */
  decided: { question: string; answer: string }[];
  round: number;
  waiting: boolean;
  /** The commit Gyro made of the review's fixes, if any. */
  commit: { short: string; subject: string; files: string[] } | null;
  /** The user stopped the run instead of answering. */
  stopped?: boolean;
}

/** The latest Ship it / Land it / single-step run of a worktree. */
export interface WorkMacro {
  macro: 'ship' | 'land' | `step:${WorkStepKey}`;
  /** waiting: stopped on questions for the user (the review after a rebase), until answered or stopped. */
  status: 'running' | 'waiting' | 'done' | 'failed';
  step: WorkStepKey | null;
  error: string | null;
  needsAck: boolean;
  /** The integration review the run's rebase got, if it rebased. */
  review?: IntegrationReview | null;
  startedAt: number;
  finishedAt: number | null;
  steps: { key: WorkStepKey; label: string; status: 'running' | 'waiting' | 'done' | 'skipped' | 'failed'; detail: string | null; at: number }[];
}

/** Ports leased to one worktree: base … base + count − 1, unique on this machine. */
export interface PortBlock {
  slot: number;
  base: number;
  count: number;
}

export interface Workspace {
  name: string;
  path: string;
  worktrees: Worktree[];
  /** Sessions from this project's worktree folders that are no longer worktrees (newest first). */
  loose: Session[];
  lastActivity: number;
  /** Closed: collapsed to its header at the end of the list, never coloured, its dock terminals killed. */
  closed?: boolean;
  /** The GitHub repo (and optionally GitHub Project) this project is linked to. */
  github?: GithubLink | null;
  /** The Nox Lumos server working this project's tickets, and those tickets; null when not linked. */
  nox?: NoxLink | null;
  /** Open PRs of the linked repo, as of `at`; absent until first fetched. */
  pulls?: { list: PullRequest[]; at: number; error: string | null } | null;
  /** The dev server dock sessions start beside. */
  dev?: DevSetting;
  /** The branch new work starts from and PRs merge into: the base branch set here, else the detected trunk. */
  trunk?: string | null;
  /** The repo's remotes, to tell origin/develop (remote) from feature/x (local). */
  remotes?: string[];
  /** The base branch setting behind `trunk`. */
  base?: BaseSetting;
  /** Its Gyro conversion, if one was ever started. */
  gyro?: GyroRun | null;
}

export type GyroStepStatus = 'pending' | 'done' | 'skipped' | 'failed';

export interface GyroStep {
  key: 'dev' | 'git' | 'prune' | 'lease' | 'gyro' | 'tests';
  label: string;
  /** Who does it: Gyro itself before the session starts, or the Claude session. */
  by: 'gyro' | 'claude';
  status: GyroStepStatus;
  detail: string | null;
  at: number | null;
}

/** A Gyro conversion: running until its session reports it finished; done only if every step was done or skipped. */
export interface GyroRun {
  status: 'running' | 'done' | 'failed';
  startedAt: number;
  finishedAt: number | null;
  /** Where the session works: a worktree made for it (or the main checkout of a repo with no commits). */
  worktree: string | null;
  sessionId: string | null;
  summary: string | null;
  /** false: everything was already in shape, so nothing changed (and the run's worktree is removed). null while running. */
  changed: boolean | null;
  steps: GyroStep[];
}

/** A project's dev command: set in Gyro (`''` for none), else detected from package.json. */
export interface DevSetting {
  command: string | null;
  detected: string | null;
}

/** A project's base branch: set in Gyro (a ref like origin/develop), else detected (the remote's HEAD, main or master). */
export interface BaseSetting {
  ref: string | null;
  detected: string | null;
  /** The set ref when it no longer resolves (deleted or renamed); `trunk` has fallen back to detected. */
  missing: string | null;
}

/** The branch name GitHub knows a ref by: origin/release/2.0 -> release/2.0; local refs stay as they are. */
export function branchName(ref: string, remotes: readonly string[] = []): string {
  const remote = remotes.find((r) => ref.startsWith(`${r}/`));
  return remote ? ref.slice(remote.length + 1) : ref;
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  branch: string;
  base: string;
  draft: boolean;
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or null when no review is needed. */
  review: string | null;
  checks: 'pass' | 'fail' | 'pending' | null;
  /** Some check is still running, even if another has already failed. */
  checksRunning: boolean;
  author: string | null;
  updatedAt: number | null;
  /** Issue numbers this PR closes. */
  closes: number[];
}

/** One CI check on a PR's head commit (a GitHub Actions job, or a commit status from another service). */
export interface PrCheck {
  name: string;
  /** The Actions workflow it belongs to, if any. */
  workflow: string | null;
  result: 'pass' | 'fail' | 'running' | 'skipped';
  /** GitHub's own word for it: SUCCESS, FAILURE, IN_PROGRESS, QUEUED, PENDING… */
  conclusion: string;
  url: string | null;
  description: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

/** A PR in full, for the PR tab. */
export interface PrDetail {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  draft: boolean;
  author: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  mergedAt: number | null;
  branch: string;
  base: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: number;
  head: string | null;
  /** The head commit's full SHA. */
  headSha: string | null;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  mergeState: string;
  review: string | null;
  reviews: { author: string; state: string; at: number | null }[];
  /** Reviewers asked who haven't answered yet. */
  requested: string[];
  labels: string[];
  assignees: string[];
  closes: { number: number; title: string; url: string }[];
  checks: PrCheck[];
  bodyHTML: string;
  /** Comments and reviews with a body, oldest first. */
  conversation: { id: string; kind: 'comment' | 'review'; author: string; at: number | null; state: string | null; bodyHTML: string; url: string }[];
  commentCount: number;
  fetchedAt: number;
}

/** An entry on a GitHub Project: its column, not the issue or PR behind it, says where it stands. */
export interface BoardItem {
  id: string;
  /** The entry on the board. */
  url: string;
  /** Its Status column; null when it has none. */
  status: string | null;
  /** In a finished column (Done, Closed, ...). */
  done: boolean;
  kind: 'issue' | 'pr' | 'draft';
  number: number | null;
  title: string;
  /** The issue or PR behind the entry; null for draft entries. */
  contentUrl: string | null;
  draft: boolean;
  branch: string | null;
  repo: string | null;
  assignees: string[];
  labels: string[];
  updatedAt: number | null;
}

export interface Board {
  title: string;
  url: string;
  total: number;
  truncated: boolean;
  columns: { id: string | null; name: string; color: string | null; done: boolean; items: BoardItem[] }[];
  fetchedAt: number;
}

/** A ticket on the GitHub Project in a stage Nox Lumos runs a workflow in. */
export interface NoxTicket {
  /** The issue's GraphQL node id. */
  id: string;
  number: number;
  title: string;
  url: string;
  /** The Project Status it's in, as Nox Lumos last saw it. */
  status: string;
  /** Nox Lumos's stage key (ANALYSIS, DEVELOPMENT, …). */
  stage: string | null;
  queueState: 'pending' | 'processing' | 'done' | 'dead';
  updatedAt: number;
  /** busy (green): Lumos has it queued or running. waiting (red): Lumos stopped on a human, CI or a failure. */
  state: 'busy' | 'waiting';
  /** What it's doing or waiting on, in a line. */
  label: string;
}

export interface NoxLink {
  /** canPrompt: the key may queue one-off prompts (tickets:prompt); null until the server's been checked. */
  server: { id: string; name: string; url: string; canPrompt?: boolean | null };
  /** owner/name whose tickets are shown. */
  repo: string | null;
  /** Linked by Gyro because the server runs the project's repo, not picked by hand. */
  auto: boolean;
  /** When the tickets were last fetched. */
  at: number | null;
  /** null until first fetched (and while the project is closed). */
  tickets: NoxTicket[] | null;
  error: string | null;
}

/** What a Lumos run decided the ticket's next step is. */
export interface NoxConclusion {
  kind: 'advance' | 'comment' | 'noop' | 'failed' | 'skipped';
  at: number;
  headline: string;
  toStatus?: string;
  /** The comment posted on the ticket with the decision. */
  comment?: string;
  reason?: string;
  error?: string;
  statusWrite?: 'written' | 'failed' | 'skipped';
}

/** One prompt Lumos handed Claude, and what came back (null while Claude is still on it). */
export interface NoxExchange {
  taskId: string;
  prompt: string;
  at: number;
  response: { ok: boolean; exitCode: number | null; output: string; error?: string; at: number } | null;
}

export interface NoxTrailEntry {
  id: number;
  at: number;
  type: string;
  message: string;
}

/** One stage run of a ticket, across its retries. */
export interface NoxRun {
  eventId: number;
  deliveryId: string;
  /** The stage (Status) the run was for. */
  status: string;
  fromStatus?: string;
  queueState: NoxTicket['queueState'];
  attempts: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  claude: NoxExchange[];
  conclusion: NoxConclusion | null;
  trail: NoxTrailEntry[];
  /** Set when the run was a one-off prompt someone asked, not a stage run. */
  prompt?: { text: string; requestedBy: string };
}

/** The ticket's card on its GitHub Project: GET /api/nox/ticket/status. itemId null: on no board. */
export interface NoxTicketStatus {
  itemId: string | null;
  project: { owner: string; number: number } | null;
  boardUrl?: string;
  options: { id: string; name: string; color: string | null; done: boolean }[];
  statusId: string | null;
}

/** A ticket as its Nox Lumos server has it: GET /api/nox/ticket. */
export interface NoxTicketDetail {
  ticket: {
    issueNodeId: string;
    repo: string;
    number: number;
    title: string;
    url: string;
    issueType?: string;
    status: string;
    since: number;
    queueState: NoxTicket['queueState'];
    attempts: number;
    lastError: string | null;
    runs: number;
    updatedAt: number;
    conclusion: NoxConclusion | null;
  };
  /** Newest first. */
  runs: NoxRun[];
  /** Trail rows for the ticket that belong to no run, oldest first. */
  other: NoxTrailEntry[];
  /** When Gyro fetched it. */
  at: number;
}

/** A Nox Lumos server added to Gyro. Its API key stays in the Gyro API; only the prefix comes out. */
export interface NoxServer {
  id: string;
  name: string;
  url: string;
  keyPrefix: string;
  addedAt: number;
  /** Names of the projects linked to it. */
  projects: string[];
  /** The last check of the key against the server: who it is, its scopes, the repos the server runs. */
  status: {
    at: number | null;
    checking: boolean;
    error: string | null;
    user?: string | null;
    keyName?: string | null;
    auth?: 'key' | 'jwt' | null;
    scopes?: string[];
    permissions?: string[];
    repos?: string[];
  };
}

export interface GithubProject {
  owner: string;
  number: number;
  title: string;
  url: string;
}

export interface GithubLink {
  /** owner/name */
  repo: string;
  url: string;
  defaultBranch: string | null;
  private: boolean;
  project: GithubProject | null;
  linkedAt: number;
}

export interface Snapshot {
  generatedAt: number;
  root: string;
  workspaces: Workspace[];
  unmatched: Session[];
  terms: Term[];
}

/** busy: Claude is working. waiting: anything else with a session (live or not) — it's on you. none: no session. */
export type State = 'busy' | 'waiting' | 'none';

export function sessionState(s: Session | undefined): State {
  if (!s) return 'none';
  // Claude goes idle when its turn ends, but a background shell, monitor or subagent it's waiting on is still work.
  return isWorking(s.live?.status) || s.live?.background ? 'busy' : 'waiting';
}

/** Claude Code's own live statuses: 'shell' (running a shell) counts as working, like 'busy'. */
export function isWorking(status: string | undefined): boolean {
  return status === 'busy' || status === 'shell';
}

/**
 * What the detail panel shows: a whole project (repo), one of its worktrees, or a loose session.
 * `path` is the repo or worktree path (the main worktree shares the repo's, hence the kind), or the session id.
 */
export interface Selection {
  kind: 'project' | 'worktree' | 'session' | 'ticket';
  /** A folder, a session id, or (for a ticket) the issue's node id. */
  path: string;
  /** For a ticket: its project, so the panel stays put once the ticket leaves Lumos's stages. */
  project?: string;
}

/**
 * A project's rows, as its card lists them: `sessions` is the main checkout, then each Gyro session
 * (newest first, ones whose worktree is gone last); `external` is every worktree with no Gyro session.
 * Loose Claude sessions are External too (ws.loose).
 */
export function splitWorktrees(ws: Workspace): { sessions: Worktree[]; external: Worktree[] } {
  const gyro = ws.worktrees
    .filter((wt) => wt.gyro && !wt.isMain)
    .sort((a, b) => Number(!!a.git.missing) - Number(!!b.git.missing) || b.lastActivity - a.lastActivity);
  return {
    sessions: [...ws.worktrees.filter((wt) => wt.isMain), ...gyro],
    external: ws.worktrees.filter((wt) => !wt.gyro && !wt.isMain),
  };
}

/** The selection is one of the project's External entries: its section opens to show it. */
export function externalHolds(ws: Workspace, sel: Selection | null): boolean {
  if (sel?.kind === 'session') return ws.loose.some((s) => s.id === sel.path);
  if (sel?.kind === 'worktree') return ws.worktrees.some((wt) => wt.path === sel.path && !wt.gyro && !wt.isMain);
  return false;
}

/** Loose sessions: live or recent ones show on the tile; older ones sit behind "+N older". */
export const LOOSE_RECENT_MS = 14 * 86_400_000;

/** Loose sessions have no worktree to wait on you, so only a running one gets a state colour. */
export function looseState(s: Session): State | 'idle' {
  return s.live ? sessionState(s) : 'idle';
}

/** An embedded claude PTY on the server (at most one per worktree). */
export interface Term {
  path: string;
  sessionId: string;
  resumed: boolean;
  pid: number;
  startedAt: number;
  exited: boolean;
  exitCode: number | null;
  attached: number;
  /** The project's dev script (`npm run dev`), run beside claude; null when it has none. */
  devCommand: string | null;
  dev: DevServer | null;
  /** Shells (Git Bash on Windows) the user opened beside claude. */
  shells?: Shell[];
}

/** An extra interactive shell in a dock session. */
export interface Shell {
  id: string;
  label: string;
  startedAt: number;
  exited: boolean;
  exitCode: number | null;
}

/** The dev server running beside a dock session, and the local URL it printed once it was up. */
export interface DevServer {
  startedAt: number;
  exited: boolean;
  exitCode: number | null;
  url: string | null;
}

export interface GraphCommit {
  h: string;
  parents: string[];
  refs: string[];
  author: string;
  at: number;
  subject: string;
}

export interface GitGraph {
  /** null before the repository's first commit. */
  head: string | null;
  trunk: string | null;
  commits: GraphCommit[];
  /** Commits on this worktree's HEAD that trunk doesn't have. */
  unique: string[];
  truncated: boolean;
  sync: BranchSync;
}

/** This worktree's branch and its remote counterpart, as of the last fetch. */
export interface BranchSync {
  /** null when HEAD is detached. */
  branch: string | null;
  /** Remote it pushes to: the upstream's, or the one a first push would publish to. */
  remote: string | null;
  /** e.g. "origin/feature"; null when the branch isn't published (or its remote branch is gone). */
  upstream: string | null;
  merge: string | null;
  /** The upstream's commit as of the last fetch; a force push is leased to it. */
  upstreamSha: string | null;
  ahead: number;
  behind: number;
}

export interface ChangedFile {
  /** Porcelain v1 status letters: index (x) and worktree (y); "??" is untracked. */
  x: string;
  y: string;
  path: string;
  from: string | null;
  added: number | null;
  removed: number | null;
}

export interface GitChanges {
  trunk: string | null;
  files: ChangedFile[];
}

/** A commit opened in the diff viewer (diffed against its first parent). */
export interface CommitInfo {
  h: string;
  short: string;
  author: string;
  at: number;
  subject: string;
  body: string;
  parents: string[];
}

/** A board entry opened in the detail panel: everything needed to read it and move it along. */
export interface BoardEntry {
  id: string;
  url: string;
  archived: boolean;
  options: { id: string; name: string; color: string | null; done: boolean }[];
  /** The Status column it's in; null when it has none. */
  statusId: string | null;
  kind: 'issue' | 'pr' | 'draft';
  number: number | null;
  title: string;
  contentUrl: string | null;
  /** The issue or PR's own state (OPEN, CLOSED, MERGED). */
  state: string | null;
  draft: boolean;
  branch: string | null;
  repo: string | null;
  author: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  assignees: string[];
  labels: string[];
  /** Rendered by GitHub. */
  bodyHTML: string;
  comments: { id: string; author: string; createdAt: number | null; bodyHTML: string; url: string }[];
  commentCount: number;
}

/** POST /api/github/issues/create: the new issue, and how far it got onto the board. */
export interface CreatedIssue {
  number: number;
  url: string;
  /** Its entry on the board; null if it couldn't be added. */
  entryId: string | null;
  /** The Status column it was put in. */
  status: string | null;
  /** The issue exists, but adding it to the board didn't fully work. */
  warning: string | null;
}

/** Which board entry the detail panel is showing: the project it belongs to, and the entry's id. */
export interface EntryTarget {
  path: string;
  id: string;
}
