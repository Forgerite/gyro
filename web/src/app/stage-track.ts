import { Component, computed, input, output } from '@angular/core';
import { WorkMacro, WorkPlan, WorkStage, WorkStepKey } from './model';

export const STAGE_LABEL: Record<WorkStage, string> = {
  setup: 'Setup',
  working: 'Working',
  'ready-to-ship': 'Ready to ship',
  'in-review': 'In review',
  'ready-to-land': 'Ready to land',
  landing: 'Landing',
  done: 'Done',
};

type Mark = 'done' | 'current' | 'blocked' | 'skipped' | 'todo';

/**
 * Each step's mark. The first pending step is current. A step the server can't run yet ("blocked", e.g. nothing
 * to commit) is just not done, unless the whole plan is blocked on a human: then the first one is coral.
 */
function marks(plan: WorkPlan): Mark[] {
  const current = plan.steps.findIndex((s) => s.status === 'pending');
  const stuck = plan.badges.includes('blocked') ? plan.steps.findIndex((s) => s.status === 'blocked') : -1;
  return plan.steps.map((s, i) =>
    i === stuck ? 'blocked' : s.status === 'done' ? 'done' : s.status === 'skipped' ? 'skipped' : i === current ? 'current' : 'todo');
}

/** The plan folded into a row: one bar per step, the same colours as StageTrack. */
@Component({
  selector: 'app-stage-strip',
  template: `
    @for (m of marks(); track $index) { <i [class]="m"></i> }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 2px; flex: none; }
    i { display: block; width: 9px; height: 4px; border-radius: 1px; background: var(--line-strong); opacity: .55; }
    i.done { background: var(--go); opacity: 1; }
    i.current { background: var(--ink); height: 8px; opacity: 1; }
    i.blocked { background: var(--danger); height: 8px; opacity: 1; }
    i.skipped { background: none; box-shadow: inset 0 0 0 1px var(--line-strong); }
  `,
  host: { role: 'img', '[attr.aria-label]': 'label()', '[title]': 'label()' },
})
export class StageStrip {
  readonly plan = input.required<WorkPlan>();
  protected readonly marks = computed(() => marks(this.plan()));
  protected readonly label = computed(() => 'Plan: ' + STAGE_LABEL[this.plan().stage].toLowerCase());
}

/** What a step's status says while a Ship it / Land it / single-step run is on it. */
const RUNNING: Record<WorkStepKey, string> = {
  commit: 'writing…', sync: 'rebasing…', push: 'pushing…', pr: 'opening…', merge: 'merging…', teardown: 'removing…', archive: 'archiving…',
};

type TrackMark = Mark | 'running' | 'waiting' | 'failed';

/**
 * The selected worktree's plan: seven steps in a line, each with a short status. While a run is shown,
 * the steps it has reached show its progress instead (running, done, failed); the rest keep the plan's.
 */
@Component({
  selector: 'app-stage-track',
  template: `
    <ol [attr.aria-label]="'Plan: ' + stage()">
      @for (s of rows(); track s.key) {
        <li [class]="s.mark" [attr.aria-current]="s.mark === 'current' || s.mark === 'running' || s.mark === 'waiting' ? 'step' : null">
          <span class="pip" aria-hidden="true"></span>{{ s.label }}
          <span class="detail" [title]="s.detail ?? ''">{{ s.short }}@if (s.detail) { <span class="sr-only">: {{ s.detail }}</span> }</span>
          @if (runnable()?.has(s.key)) {
            <button type="button" class="run" (click)="run.emit(s.key)" [disabled]="runDisabled()"
                    [title]="runTitle(s.key)">{{ runLabel(s.key) }}</button>
          }
        </li>
      }
    </ol>
  `,
  styles: `
    :host { display: block; }
    ol { display: flex; list-style: none; margin: 0; padding: 0; }
    li { flex: 1; position: relative; display: flex; flex-direction: column; gap: 6px; font-size: 11px; line-height: 14px; color: var(--ink-3); min-width: 0; }
    li::before { content: ''; position: absolute; top: 5px; left: 14px; right: 4px; height: 2px; background: var(--line); }
    li:last-child::before { display: none; }
    .pip { position: relative; z-index: 1; width: 12px; height: 12px; border-radius: var(--radius-pill); border: 2px solid var(--line-strong); background: var(--ground-1); box-sizing: border-box; }
    li.done { color: var(--ink-2); }
    li.done::before { background: var(--go); }
    li.done .pip { border-color: var(--go); background: var(--go); }
    li.current { color: var(--ink); font-weight: 600; }
    li.current .pip { border-color: var(--ink); box-shadow: 0 0 0 3px var(--ground-3); }
    li.blocked { color: var(--danger-ink); font-weight: 600; }
    li.blocked .pip { border-color: var(--danger); background: var(--danger); border-radius: var(--radius-sm); transform: rotate(45deg) scale(.85); }
    li.skipped { text-decoration: line-through; }
    li.running { color: var(--ink); font-weight: 600; }
    /* "rebasing…": the ellipsis would otherwise wrap onto a line of its own. */
    li.running .detail { white-space: nowrap; }
    li.running .pip { border-color: var(--ink); border-top-color: transparent; animation: spin .8s linear infinite; }
    /* Waiting on the user (questions after a rebase): the signal colour, like a session waiting on you. */
    li.waiting { color: var(--signal-ink); font-weight: 600; }
    li.waiting .pip { border-color: var(--signal); background: var(--signal); }
    li.failed { color: var(--danger-ink); font-weight: 600; }
    li.failed .pip { border-color: var(--danger); background: var(--danger); }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { li.running .pip { animation: none; border-top-color: var(--ink); background: var(--ground-3); } }
    .run {
      align-self: flex-start; display: inline-flex; align-items: center; height: 20px; padding: 0 4px; margin-top: 2px;
      border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: none; color: var(--ink);
      font: 500 11px/1 var(--font-sans); cursor: pointer; white-space: nowrap;
    }
    /* The last column's button grows leftward, staying inside the card (Remove, beside it, never has one). */
    li:last-child .run { align-self: flex-end; }
    .run:hover:not(:disabled) { background: var(--ground-2); }
    .run:disabled { opacity: .45; cursor: default; }
    .detail { font: 400 11px/14px var(--font-sans); color: var(--ink-3); padding-right: 6px; overflow-wrap: anywhere; text-decoration: none; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  `,
})
export class StageTrack {
  readonly plan = input.required<WorkPlan>();
  /** Steps that get their own run button (the manual knobs); null hides them all. */
  readonly runnable = input<ReadonlySet<string> | null>(null);
  readonly runDisabled = input(false);
  /** The run to show on the track (running, or failed and not yet dismissed); null shows just the plan. */
  readonly progress = input<WorkMacro | null>(null);
  /** Run one step by key. */
  readonly run = output<string>();

  /** One short verb, to fit a seventh of the panel; the tooltip says what it does. */
  protected runLabel(key: string): string {
    return ({ commit: 'Commit', sync: 'Rebase', push: 'Push', pr: 'Open', merge: 'Merge', teardown: 'Remove', archive: 'Archive' } as Record<string, string>)[key] ?? 'Run';
  }

  protected runTitle(key: string): string {
    return ({
      commit: 'Stage everything and commit, with a message Claude writes',
      sync: 'Rebase onto the base branch',
      push: 'Push the branch',
      pr: 'Open a pull request',
      merge: 'Merge the pull request',
      teardown: 'Remove the worktree',
      archive: 'Archive the session',
    } as Record<string, string>)[key] ?? 'Run just this step';
  }
  protected readonly rows = computed(() => {
    const plan = this.plan();
    const m = marks(plan);
    const ran = this.progress()?.steps ?? [];
    return plan.steps.map((s, i) => {
      const r = ran.find((x) => x.key === s.key);
      // During a run the running step is the one to watch, not the plan's next one.
      if (!r) return { ...s, mark: (ran.length && m[i] === 'current' ? 'todo' : m[i]) as TrackMark };
      // A skipped step was already done; either way the run got past it.
      const mark: TrackMark = r.status === 'running' ? 'running' : r.status === 'waiting' ? 'waiting' : r.status === 'failed' ? 'failed' : 'done';
      const short = mark === 'running' ? RUNNING[s.key] : mark === 'waiting' ? 'your call' : mark;
      return { ...s, mark, short, detail: r.detail ?? s.detail };
    });
  });
  protected readonly stage = computed(() => STAGE_LABEL[this.plan().stage].toLowerCase());
}
