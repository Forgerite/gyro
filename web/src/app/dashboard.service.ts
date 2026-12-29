import { DestroyRef, Service, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, tap } from 'rxjs';
import { ChangedFile, CommitInfo, EntryTarget, PrDetail, Session, Snapshot, State, Term, WorkStepKey, WorkView, Worktree, looseState, sessionState } from './model';

const POLL_MS = 3000;
/**
 * While the tab is hidden (minimized, behind another tab): each snapshot can make the server run git
 * across every worktree, so it slows right down, but keeps going so the "checks went green" chime still sounds.
 */
const HIDDEN_POLL_MS = 30_000;
const PANEL_TAB_KEY = 'gyro.panelTab';
const EXTERNAL_OPEN_KEY = 'gyro.externalOpen';
const DIFF_MODE_KEY = 'gyro.diffMode';
const DOCK_OPEN_KEY = 'gyro.dockOpen';
const QUICK_LAYOUT_KEY = 'gyro.quickLayout';

export type DiffMode = 'inline' | 'split';

/** The diff viewer's target: one changed file, plus its siblings for next/previous. */
export interface DiffTarget {
  path: string;
  file: string;
  files: ChangedFile[];
  /** Set when viewing a commit from the graph; otherwise the working-tree changes. */
  commit?: CommitInfo;
  /** Working-tree mode: which side of the index the selected file is shown from. */
  view?: DiffSide;
}

export type DiffSide = 'staged' | 'unstaged';

/** Working-tree entries in list order: staged files, then unstaged (a partly staged file is in both). */
export function workingEntries(files: ChangedFile[]): { file: string; view: DiffSide }[] {
  return [
    ...files.filter((f) => f.x !== ' ' && f.x !== '?').map((f) => ({ file: f.path, view: 'staged' as const })),
    ...files.filter((f) => f.x === '?' || f.y !== ' ').map((f) => ({ file: f.path, view: 'unstaged' as const })),
  ];
}

export type PanelTab = 'session' | 'agent' | 'git' | 'pr';
export type ProjectTab = 'overview' | 'issues';

/** A header preset that gives one of the four quadrants most of the screen. */
export type QuickLayout = 'tiles' | 'detail' | 'terminal' | 'preview';
const QUICK_LAYOUTS: readonly string[] = ['tiles', 'detail', 'terminal', 'preview'];

function loadPanelTab(): PanelTab {
  try {
    const t = localStorage.getItem(PANEL_TAB_KEY);
    return t === 'agent' || t === 'git' || t === 'pr' ? t : 'session';
  } catch {
    return 'session';
  }
}

@Service()
export class DashboardService {
  private readonly http = inject(HttpClient);

  readonly snapshot = signal<Snapshot | null>(null);
  readonly error = signal<string | null>(null);
  /** Ticks with each poll so relative times re-render. */
  readonly now = signal(Date.now());

  /** Worktree path of the terminal tab shown in the dock. */
  readonly activeTerm = signal<string | null>(null);
  /** Bumped to ask the active terminal to take keyboard focus. */
  readonly focusTerm = signal(0);
  /** Terminals between "user asked" and "claude drew something", keyed by worktree path. */
  readonly starting = signal<Record<string, Starting>>({});

  /** Which view the worktree panel shows; remembered across worktrees and reloads. */
  readonly panelTab = signal<PanelTab>(loadPanelTab());

  /** Which view the project panel shows. Kept here because opening a board entry replaces that panel. */
  readonly projectTab = signal<ProjectTab>('overview');

  /** Terminal dock expanded, or collapsed to its tab strip. */
  readonly dockOpen = signal(load(DOCK_OPEN_KEY) !== 'false');

  setDockOpen(open: boolean): void {
    if (!open) this.previewFull.set(false);
    this.dockOpen.set(open);
    save(DOCK_OPEN_KEY, String(open));
  }

  /** The preview pane covers the whole dashboard (not the browser's own full screen). */
  readonly previewFull = signal(false);

  /** The quick layout the dividers were last set to; null once one is dragged by hand. */
  readonly quickLayout = signal<QuickLayout | null>(loadQuickLayout());

  setQuickLayout(layout: QuickLayout | null): void {
    if (this.quickLayout() === layout) return;
    this.quickLayout.set(layout);
    save(QUICK_LAYOUT_KEY, layout ?? '');
  }

  /** Board entry open in the detail panel (over whatever is selected); null when closed. */
  readonly entry = signal<EntryTarget | null>(null);
  /** Bumped when an entry moves, so boards on screen reload (the server already dropped its cached copy). */
  readonly boardTick = signal(0);

  boardChanged(): void {
    this.boardTick.update((n) => n + 1);
  }

  /** File shown in the diff viewer (covers the tile area); null when closed. */
  readonly diffView = signal<DiffTarget | null>(null);
  readonly diffMode = signal<DiffMode>(load(DIFF_MODE_KEY) === 'inline' ? 'inline' : 'split');

  setDiffMode(mode: DiffMode): void {
    this.diffMode.set(mode);
    save(DIFF_MODE_KEY, mode);
  }

  /** Step to the next/previous changed file in the open diff. */
  stepDiff(delta: number): void {
    const d = this.diffView();
    if (!d) return;
    if (!d.commit) {
      const list = workingEntries(d.files);
      const i = list.findIndex((e) => e.file === d.file && e.view === d.view);
      const next = list[i + delta];
      if (next) this.diffView.set({ ...d, ...next });
      return;
    }
    const i = d.files.findIndex((f) => f.path === d.file);
    const next = d.files[i + delta];
    if (next) this.diffView.set({ ...d, file: next.path });
  }

  setPanelTab(tab: PanelTab): void {
    this.panelTab.set(tab);
    try { localStorage.setItem(PANEL_TAB_KEY, tab); } catch { /* storage unavailable */ }
  }

  /** Projects whose External section is open (collapsed by default), remembered across reloads. */
  readonly externalOpen = signal<ReadonlySet<string>>(new Set(loadList(EXTERNAL_OPEN_KEY)));

  toggleExternal(path: string): void {
    const next = new Set(this.externalOpen());
    if (!next.delete(path)) next.add(path);
    this.externalOpen.set(next);
    save(EXTERNAL_OPEN_KEY, JSON.stringify([...next]));
  }

  /** Mark a Gyro session done whose worktree is already gone (the server refuses while it exists). */
  markSessionDone(path: string) {
    return this.http.post<WorkView>('/api/work/done', { path });
  }

  /** Bumped whenever terminals change locally, so slower in-flight snapshots don't resurrect old ones. */
  private termsVersion = 0;

  constructor() {
    this.refresh();
    let last = Date.now();
    const poll = () => {
      if (document.hidden && Date.now() - last < HIDDEN_POLL_MS - POLL_MS / 2) return;
      last = Date.now();
      this.refresh();
    };
    const id = setInterval(poll, POLL_MS);
    // Back in view: catch up at once rather than on the next tick.
    const shown = () => !document.hidden && Date.now() - last > POLL_MS / 2 && poll();
    document.addEventListener('visibilitychange', shown);
    inject(DestroyRef).onDestroy(() => (clearInterval(id), document.removeEventListener('visibilitychange', shown)));
  }

  refresh(): void {
    const version = this.termsVersion;
    this.http.get<Snapshot>('/api/snapshot').subscribe({
      next: (s) => {
        const terms = version === this.termsVersion ? s.terms : (this.snapshot()?.terms ?? s.terms);
        this.snapshot.set({ ...s, terms });
        this.error.set(null);
        this.now.set(Date.now());
      },
      error: (e) => this.error.set(e.message ?? 'API unreachable'),
    });
  }

  open(action: 'external' | 'code' | 'explorer', path: string, sessionId?: string): void {
    this.http.post('/api/open', { action, path, sessionId }).subscribe({
      error: (e) => this.error.set(e.error?.error ?? e.message),
    });
  }

  /**
   * Start (or resume) claude in the dock for this worktree, then show and focus it. A new session for a
   * board `entry` opens on that entry: the server fetches it and briefs claude.
   */
  startTerm(path: string, sessionId?: string, entry?: string): void {
    if (this.starting()[path]) return this.showTerm(path);
    // Show the placeholder tab and overlay right away; the POST and claude's boot happen behind it.
    this.starting.update((m) => ({ ...m, [path]: { at: Date.now(), resume: !!sessionId } }));
    this.showTerm(path);
    this.http.post<{ terms: Term[] }>('/api/terms', { action: 'start', path, sessionId, ...(entry ? { entry } : {}) }).subscribe({
      next: ({ terms }) => {
        this.setTerms(terms);
        this.showTerm(path);
      },
      error: (e) => {
        const msg = e.error?.error ?? e.message;
        this.starting.update((m) => ({ ...m, [path]: { ...m[path], failed: msg } }));
        this.error.set(msg);
      },
    });
  }

  /** "Fix in session" asks in flight, by worktree path. */
  readonly fixing = signal<Record<string, true>>({});

  /**
   * Hand PR `number`'s failing checks to the worktree's Claude: typed into its running dock session,
   * else its latest session is resumed (or a new one started) on it. Then show that terminal.
   */
  fixPr(path: string, number: number, resume: boolean): void {
    if (this.fixing()[path]) return;
    const running = this.snapshot()?.terms.some((t) => t.path === path && !t.exited);
    // No session up yet: show the boot placeholder while claude starts, as startTerm does.
    const placed = !running && !this.starting()[path];
    if (placed) this.starting.update((m) => ({ ...m, [path]: { at: Date.now(), resume } }));
    this.fixing.update((m) => ({ ...m, [path]: true }));
    this.showTerm(path);
    const done = () => this.fixing.update(({ [path]: _, ...rest }) => rest);
    this.http.post<{ terms: Term[]; how: 'sent' | 'resumed' | 'started' }>('/api/terms', { action: 'fix-pr', path, number }).subscribe({
      next: ({ terms, how }) => {
        done();
        if (placed && how === 'sent') this.doneStarting(path);
        this.setTerms(terms);
        this.showTerm(path);
      },
      error: (e) => {
        done();
        if (placed) this.doneStarting(path);
        this.error.set(e.error?.error ?? e.message);
      },
    });
  }

  /** Squash-merges in flight, by worktree path; and each worktree's PR as it read once merged. */
  readonly merging = signal<Record<string, true>>({});
  readonly prMerged = signal<Record<string, PrDetail>>({});

  /** Squash-merge PR `number` through GitHub. The server re-checks it's ready first. */
  mergePr(path: string, number: number): void {
    if (this.merging()[path]) return;
    this.merging.update((m) => ({ ...m, [path]: true }));
    const done = () => this.merging.update(({ [path]: _, ...rest }) => rest);
    this.http.post<PrDetail>('/api/github/pr/merge', { path, number }).subscribe({
      next: (pr) => {
        done();
        this.prMerged.update((m) => ({ ...m, [path]: pr }));
        this.refresh(); // the snapshot drops the PR from the open list
      },
      error: (e) => {
        done();
        this.error.set(e.error?.error ?? e.message);
      },
    });
  }

  /** Convert a project to Gyro: Gyro's own steps run now, then a Claude session starts in a worktree made for it. */
  convertToGyro(path: string): Observable<{ worktree: string }> {
    return this.http.post<{ worktree: string; terms: Term[] }>('/api/gyro/convert', { path }).pipe(
      tap(({ worktree, terms }) => this.termStarted(worktree, terms)),
    );
  }

  /** The server started a dock terminal (e.g. a Gyro conversion): take its terminal list and show that one. */
  termStarted(path: string, terms: Term[]): void {
    this.setTerms(terms);
    this.showTerm(path);
    this.refresh();
  }

  /** First output from claude (or the start was abandoned): drop the startup indicator. */
  doneStarting(path: string): void {
    const st = this.starting()[path];
    if (!st) return;
    if (!st.failed) console.info(`[gyro] claude ready in ${Date.now() - st.at}ms`, path);
    this.starting.update(({ [path]: _, ...rest }) => rest);
  }

  /** Bumped after stage/unstage/discard/commit so the Git tab reloads its history and changes. */
  readonly gitTick = signal(0);

  /** Run a git action in a worktree; resolves with the fresh change list. */
  gitAction(
    path: string,
    body: {
      action: 'stage' | 'unstage' | 'discard' | 'commit' | 'stageHunk' | 'unstageHunk' | 'fetch' | 'pull' | 'push' | 'forcePush';
      files?: string[];
      all?: boolean;
      message?: string;
      /** Hunk actions: which file, which side's diff, which hunk (by index). */
      file?: string;
      view?: DiffSide;
      hunk?: number;
      /** forcePush: the upstream commit the user saw; the push fails if the remote has moved from it. */
      expect?: string;
    },
  ) {
    return this.http.post<{ files: ChangedFile[]; note?: string }>('/api/git/action', { path, ...body });
  }

  /** Compose commit (Claude writes the message and commits) in flight, by worktree path → start time. */
  readonly composing = signal<Record<string, number>>({});
  /** Last compose outcome per worktree, until the next commit attempt there. */
  readonly composed = signal<Record<string, ComposeOutcome>>({});

  /** Smart feature: hand the staged changes to Claude to describe and commit. `hint` steers the message. */
  composeCommit(path: string, hint: string): void {
    if (this.composing()[path]) return;
    this.composing.update((m) => ({ ...m, [path]: Date.now() }));
    this.clearComposed(path);
    const done = (o: ComposeOutcome) => {
      this.composing.update(({ [path]: _, ...rest }) => rest);
      this.composed.update((m) => ({ ...m, [path]: o }));
      this.gitChanged();
    };
    this.http.post<ComposeResult>('/api/git/compose', { path, hint }).subscribe({
      next: (r) => done({ ok: `Committed ${r.commit.short} · ${r.commit.subject}`, warning: r.warning }),
      error: (e) => done({ error: e.error?.error ?? e.message }),
    });
  }

  /** Create PR in flight, by worktree path → start time; and the last outcome per worktree. */
  readonly creatingPr = signal<Record<string, number>>({});
  readonly prCreated = signal<Record<string, PrOutcome>>({});

  /** Smart feature: push the branch, then Claude writes the PR (linking its issue) and opens it. */
  createPr(path: string): void {
    if (this.smartBusy(path)) return;
    this.creatingPr.update((m) => ({ ...m, [path]: Date.now() }));
    this.clearPrCreated(path);
    const done = (o: PrOutcome) => {
      this.creatingPr.update(({ [path]: _, ...rest }) => rest);
      this.prCreated.update((m) => ({ ...m, [path]: o }));
      this.gitChanged();
      this.refresh(); // the snapshot carries the new PR
    };
    this.http.post<PrResult>('/api/github/pr', { path }).subscribe({
      next: (r) => done({ result: r, at: Date.now() }),
      error: (e) => done({ error: e.error?.error ?? e.message }),
    });
  }

  clearPrCreated(path: string): void {
    if (this.prCreated()[path]) this.prCreated.update(({ [path]: _, ...rest }) => rest);
  }

  /** Ship it / Land it / single-step POSTs in flight, by worktree path (until the macro shows in the snapshot). */
  readonly workPosting = signal<Record<string, true>>({});
  /** Worktrees whose latest work macro is running, from the snapshot: the server-visible busy state. */
  private readonly macroRunning = computed(() => {
    const paths = new Set<string>();
    for (const ws of this.snapshot()?.workspaces ?? []) {
      for (const wt of ws.worktrees) if (wt.work?.macro?.status === 'running') paths.add(wt.path);
    }
    return paths;
  });

  /** Run one lifecycle step (a manual knob), or a whole macro via ship()/land(). */
  runStep(path: string, step: WorkStepKey, opts: { ack?: boolean; deleteRemote?: boolean } = {}): void {
    this.workPost(path, '/api/work/step', { path, step, ...opts });
  }

  /** Ship it: commit → sync (when behind) → push → create PR. Stops at the PR for review. */
  ship(path: string): void {
    this.workPost(path, '/api/work/ship', { path });
  }

  /** Land it: merge → remove the worktree → archive. Only enabled once the PR gate is green. */
  land(path: string, opts: { ack?: boolean; deleteRemote?: boolean } = {}): void {
    this.workPost(path, '/api/work/land', { path, ...opts });
  }

  /** Answer the questions a waiting run asked (blank answers leave the call to Claude); the run then carries on. */
  answerReview(path: string, answers: { id: string; answer: string }[]): void {
    this.workPost(path, '/api/work/answer', { path, answers });
  }

  /** Stop a run waiting on answers: the rebase stays, the rest of the run doesn't happen. */
  stopReview(path: string): void {
    this.workPost(path, '/api/work/stop', { path });
  }

  private workPost(path: string, url: string, body: object): void {
    if (this.workBusy(path)) return;
    this.workPosting.update((m) => ({ ...m, [path]: true }));
    const done = () => this.workPosting.update(({ [path]: _, ...rest }) => rest);
    this.http.post<WorkView>(url, body).subscribe({
      next: () => {
        done();
        this.gitChanged(); // the snapshot carries the macro's progress from here
      },
      error: (e) => {
        done();
        this.error.set(e.error?.error ?? e.message);
        this.refresh();
      },
    });
  }

  /** A work macro is running (or just asked for) in this worktree. */
  workBusy(path: string): boolean {
    return !!this.workPosting()[path] || this.macroRunning().has(path);
  }

  /** A smart feature (compose, PR, or a work macro such as a rebase) is working in this worktree: other git actions wait. */
  smartBusy(path: string): boolean {
    return !!this.composing()[path] || !!this.creatingPr()[path] || this.workBusy(path);
  }

  /** A worktree tile's colour: a smart feature, a session still booting in the dock or the PR's CI running counts as working. */
  worktreeState(wt: Worktree): State {
    // A Gyro session whose worktree is gone can't be worked on or wait for you; its row says so instead.
    if (wt.git.missing) return 'none';
    // A run waiting on answers to its questions waits on you, whatever the terminal is doing.
    if (wt.work?.macro?.status === 'waiting' && !this.workPosting()[wt.path]) return 'waiting';
    if (this.smartBusy(wt.path)) return 'busy';
    const st = this.starting()[wt.path];
    if (st && !st.failed) return 'busy';
    if (wt.pr?.checksRunning) return 'busy';
    return sessionState(wt.sessions[0]);
  }

  /** A loose session's colour: only a running one has one; a dock terminal still booting counts as working. */
  looseSessionState(s: Session): State | 'idle' {
    const st = s.cwd ? this.starting()[s.cwd] : undefined;
    if (st && !st.failed) return 'busy';
    return looseState(s);
  }

  clearComposed(path: string): void {
    if (this.composed()[path]) this.composed.update(({ [path]: _, ...rest }) => rest);
  }

  /** Close a project (kills its dock terminals) or reopen it. Updates the tile right away. */
  setProjectClosed(path: string, closed: boolean): void {
    this.snapshot.update((s) => s && { ...s, workspaces: s.workspaces.map((w) => (w.path === path ? { ...w, closed } : w)) });
    this.http.post<{ terms?: Term[] }>('/api/projects/close', { path, closed }).subscribe({
      next: ({ terms }) => {
        if (terms) this.setTerms(terms);
        for (const p of Object.keys(this.starting())) if (terms && !terms.some((t) => t.path === p)) this.doneStarting(p);
        this.refresh();
      },
      error: (e) => {
        this.error.set(e.error?.error ?? e.message);
        this.refresh();
      },
    });
  }

  /** After a git action: tell the Git tab and the tiles. */
  gitChanged(): void {
    this.gitTick.update((n) => n + 1);
    this.refresh();
  }

  closeTerm(path: string): void {
    this.doneStarting(path);
    this.http.post<{ terms: Term[] }>('/api/terms', { action: 'close', path }).subscribe({
      next: ({ terms }) => this.setTerms(terms),
      error: (e) => this.error.set(e.error?.error ?? e.message),
    });
  }

  /** Restart or stop the dev server beside a dock session. */
  devServer(path: string, run: boolean): void {
    this.http.post<{ terms: Term[] }>('/api/terms', { action: run ? 'dev-start' : 'dev-stop', path }).subscribe({
      next: ({ terms }) => this.setTerms(terms),
      error: (e) => this.error.set(e.error?.error ?? e.message),
    });
  }

  /** Open another shell beside a dock session; `done` gets its id. */
  openShell(path: string, done: (id: string) => void): void {
    const before = new Set(this.snapshot()?.terms.find((t) => t.path === path)?.shells?.map((s) => s.id));
    this.http.post<{ terms: Term[] }>('/api/terms', { action: 'shell-start', path }).subscribe({
      next: ({ terms }) => {
        this.setTerms(terms);
        const added = terms.find((t) => t.path === path)?.shells?.find((s) => !before.has(s.id));
        if (added) done(added.id);
      },
      error: (e) => this.error.set(e.error?.error ?? e.message),
    });
  }

  closeShell(path: string, id: string): void {
    this.http.post<{ terms: Term[] }>('/api/terms', { action: 'shell-close', path, id }).subscribe({
      next: ({ terms }) => this.setTerms(terms),
      error: (e) => this.error.set(e.error?.error ?? e.message),
    });
  }

  private setTerms(terms: Term[]): void {
    this.termsVersion++;
    this.snapshot.update((s) => (s ? { ...s, terms } : s));
  }

  showTerm(path: string, focus = true): void {
    this.activeTerm.set(path);
    if (focus) {
      this.setDockOpen(true);
      this.focusTerm.update((n) => n + 1);
    }
  }
}

interface ComposeResult {
  commit: { h: string; short: string; subject: string };
  warning: string | null;
}

export interface PrResult {
  pr: { number: number; title: string; url: string; closes: number[] };
  pushNote: string | null;
  /** e.g. uncommitted files that weren't part of the PR. */
  warning: string | null;
}

export interface PrOutcome {
  result?: PrResult;
  /** When the PR was created. */
  at?: number;
  error?: string;
}

export interface ComposeOutcome {
  ok?: string;
  warning?: string | null;
  error?: string;
}

export interface Starting {
  at: number;
  resume: boolean;
  /** Set when the server refused or failed to start the terminal. */
  failed?: string;
}

function loadQuickLayout(): QuickLayout | null {
  const v = load(QUICK_LAYOUT_KEY);
  return v && QUICK_LAYOUTS.includes(v) ? (v as QuickLayout) : null;
}

function loadList(key: string): string[] {
  try {
    const v: unknown = JSON.parse(load(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function load(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function save(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}
