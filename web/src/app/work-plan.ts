import { Component, computed, inject, input, signal } from '@angular/core';
import { DashboardService } from './dashboard.service';
import { IntegrationReviewPanel } from './integration-review';
import { StageTrack } from './stage-track';
import { WorkMacro, WorkStepKey, Worktree } from './model';

const LAND_KEYS: ReadonlySet<string> = new Set(['merge', 'teardown', 'archive']);

/**
 * A work session's lifecycle: the seven steps as a track (a ready step gets its own run button),
 * with each macro bracketing the steps it runs. Ship it runs commit → sync → push → PR and stops there for review; Land it
 * (merge → teardown → archive) stays disabled until the PR is clean AND the branch is current with
 * its base, and asks for a second press, on a Confirm button beside it, first.
 */
@Component({
  selector: 'app-work-plan',
  imports: [StageTrack, IntegrationReviewPanel],
  template: `
    @let w = wt();
    @if (w.work?.plan; as p) {
      @let canShip = shipLeft() && p.stage !== 'ready-to-land' && p.stage !== 'landing' && p.stage !== 'done';
      @let asking = waitingRun();
      @let shipOff = !canShip || busy() || working() || asking || p.stage === 'setup';
      @let landOff = busy() || asking || p.stage !== 'ready-to-land';
      <section class="plan" aria-label="Session lifecycle">
        <app-stage-track [plan]="p" [progress]="macroShown()" [runnable]="macroShown() || landing() ? null : runnable()" [runDisabled]="busy() || working()" (run)="runStep($event)" />

        <!-- One bracket per macro under its half of the track: Ship it ends commit…PR, Land it ends merge…archive. -->
        <div class="phases" [style.grid-template-columns]="'repeat(' + (shipSteps().length + landSteps().length) + ', minmax(0, 1fr))'">
          <div class="phase ship" [class.due]="canShip && !shipOff" [style.grid-column]="'1 / span ' + shipSteps().length">
            <button type="button" class="btn sm" [class.primary]="canShip && !shipOff" [class.secondary]="!(canShip && !shipOff)"
                    (click)="api.ship(w.path)" [disabled]="shipOff"
                    [title]="!canShip ? 'Shipped: the PR is open'
                      : asking ? 'Answer the questions about the rebase (or stop that run) first'
                      : p.stage === 'setup' ? 'Nothing to ship yet — no changes or commits in this worktree'
                      : working() ? 'Wait until the work here finishes (Claude is still working)'
                      : 'Commit leftovers, rebase if behind, push, and open a PR — then stop for your review'">
              {{ asking ? 'Waiting on you' : busy() && canShip ? 'Working…' : canShip ? 'Ship it' : 'Shipped' }}
            </button>
          </div>
          <div class="phase land" [class.due]="!landOff" [style.grid-column]="(shipSteps().length + 1) + ' / span ' + landSteps().length">
            @if (p.stage !== 'done') {
              @let confirming = landing() && !landOff;
              <!-- Pressed again, Land it cancels. -->
              <button type="button" class="btn sm" [class.primary]="!landOff && !confirming" [class.secondary]="landOff || confirming"
                      (click)="setLanding(!confirming)" [disabled]="landOff" [attr.aria-pressed]="landOff ? null : confirming"
                      [title]="p.stage === 'ready-to-land' ? 'Merge the PR, remove the worktree, archive the session' : 'Enabled once the PR is clean and the branch is up to date with ' + w.work!.session.base">
                {{ p.stage === 'landing' ? 'Landing…' : 'Land it' }}
              </button>
              @if (confirming) {
                <!-- Landing removes the worktree: uncommitted files go with it, so the button says so. -->
                <button type="button" class="btn sm primary" (click)="land()" (keydown.escape)="setLanding(false)"
                        [title]="w.git.dirty ? 'Land, and lose the uncommitted files with the worktree' : 'Merge the PR, remove the worktree, archive the session'">
                  {{ w.git.dirty ? 'Discard ' + w.git.dirty + ' file' + (w.git.dirty === 1 ? '' : 's') : 'Confirm' }}
                </button>
              }
            } @else {
              <span class="done-note">Landed</span>
            }
          </div>
        </div>

        @if (p.blockedReason || p.badges.length) {
          <p class="blocked" role="status"><span class="ring sm failing" aria-hidden="true"></span>Blocked@if (p.blockedReason) {: {{ p.blockedReason }}}</p>
        }

        <!-- The review after a rebase: its questions while the run waits on them, then what it found, until dismissed. -->
        @if (reviewShown(); as rv) {
          <app-integration-review [review]="rv.review" [waiting]="rv.waiting" [busy]="busy()"
                                  (answer)="api.answerReview(w.path, $event)" (stop)="api.stopReview(w.path)"
                                  (dismiss)="reviewDismissed.set(rv.startedAt)" />
        }

        <!-- A run's progress is on the track; only a failure gets a line, with the whole error on hover. -->
        @if (macroShown(); as m) {
          @if (m.status === 'failed') {
            <p class="failed" role="alert">
              <span class="why" [title]="m.error ?? ''">{{ failedLabel(m) }} {{ m.review?.stopped ? 'stopped' : 'failed' }}@if (m.error) {: {{ m.error }}}</span>
              <button type="button" class="link" (click)="dismissed.set(m.startedAt)">dismiss</button>
            </p>
          }
        }
      </section>
    }
  `,
  styles: `
    /* The parent sets the inset: none inside the session card, 12px when it sits on its own. */
    :host { display: block; flex: none; min-width: 0; }
    :host(.top) { padding: var(--space-3) var(--space-4) 0; }
    .plan { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); background: var(--ground-0); border: 1px solid var(--line); border-radius: var(--radius-lg); padding: var(--space-3); }
    /* Same column widths as the track (each step is one equal share), so a bracket sits under its own steps. */
    .phases { display: grid; }
    .phase { display: flex; align-items: center; justify-content: flex-end; gap: var(--space-2); padding: var(--space-2) var(--space-2) 0 0; border-top: 2px solid var(--line); margin-right: var(--space-2); min-width: 0; }
    .phase.land { margin-right: 0; flex-wrap: wrap; row-gap: var(--space-1); }
    .phase.due { border-top-color: var(--ink); }
    .done-note { font-size: 12px; color: var(--go-ink); }
    .blocked { display: flex; align-items: center; gap: var(--space-2); margin: 0; font-size: 12px; color: var(--danger-ink); overflow-wrap: anywhere; }
    .link { background: none; border: none; padding: 0; color: var(--ink-3); font: inherit; font-size: 11px; cursor: pointer; }
    .link:hover { color: var(--ink); text-decoration: underline; }
    .failed { display: flex; align-items: baseline; gap: var(--space-2); margin: 0; font-size: 12px; color: var(--danger-ink); }
    /* Two lines at most: the whole error is in the tooltip. */
    .failed .why { flex: 1; min-width: 0; overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
  `,
})
export class WorkPlan {
  readonly wt = input.required<Worktree>();

  protected readonly api = inject(DashboardService);
  /** The worktree whose Land it is waiting on Confirm; tied to it, so moving to another worktree cancels it. */
  private readonly landingFor = signal<string | null>(null);
  protected readonly landing = computed(() => this.landingFor() === this.wt().path);

  protected setLanding(on: boolean): void {
    this.landingFor.set(on ? this.wt().path : null);
  }
  /** startedAt of the finished macro run the user dismissed. */
  protected readonly dismissed = signal<number | null>(null);

  /** The latest run stopped on questions for the user: nothing else starts until they're answered or it's stopped. */
  protected readonly waitingRun = computed(() => this.wt().work?.macro?.status === 'waiting');
  protected readonly busy = computed(() => this.api.workBusy(this.wt().path) || this.api.smartBusy(this.wt().path));
  /** The tile is green (Claude mid-turn, a session booting, checks running): shipping now would catch half-done work. */
  protected readonly working = computed(() => this.api.worktreeState(this.wt()) === 'busy');

  /** Ship it covers commit…pr; Land it covers merge → teardown → archive. */
  protected readonly shipSteps = computed(() => (this.wt().work?.plan?.steps ?? []).filter((s) => !LAND_KEYS.has(s.key)));
  protected readonly landSteps = computed(() => (this.wt().work?.plan?.steps ?? []).filter((s) => LAND_KEYS.has(s.key)));

  /** Ship's half (commit…pr) isn't finished: the primary action is Ship it. */
  protected readonly shipLeft = computed(() => this.shipSteps().some((s) => s.status !== 'done' && s.status !== 'skipped'));

  /** The latest macro run, while it runs and until its outcome is dismissed. */
  protected readonly macroShown = computed(() => {
    const m = this.wt().work?.macro;
    if (!m || m.startedAt === this.dismissed()) return null;
    return m.status === 'running' || m.status === 'waiting' || m.status === 'failed' ? m : null;
  });

  /** startedAt of the run whose finished review the user dismissed. */
  protected readonly reviewDismissed = signal<number | null>(null);
  /**
   * The latest run's integration review: always while the run waits on its questions; once the run is
   * over, until dismissed. Hidden while the run is still going (the track shows that).
   */
  protected readonly reviewShown = computed(() => {
    const m = this.wt().work?.macro;
    if (!m?.review) return null;
    const waiting = m.status === 'waiting';
    if (!waiting && (m.status === 'running' || m.startedAt === this.reviewDismissed())) return null;
    return { review: m.review, waiting, startedAt: m.startedAt };
  });

  /**
   * The manual knobs: pending rows only — the evaluator marks a step with unmet prerequisites as
   * blocked, with the reason as its detail. Teardown stays behind the Archive/Land flows (the ack).
   */
  protected readonly runnable = computed(() => {
    const steps = this.wt().work?.plan?.steps ?? [];
    return new Set(steps.filter((s) => s.status === 'pending' && s.key !== 'teardown').map((s) => s.key));
  });

  /** The step a failed run stopped at, by name. */
  protected failedLabel(m: WorkMacro): string {
    const key = m.step ?? m.steps.find((s) => s.status === 'failed')?.key;
    return this.wt().work?.plan?.steps.find((s) => s.key === key)?.label ?? 'Step';
  }

  protected runStep(step: string): void {
    this.api.runStep(this.wt().path, step as WorkStepKey);
  }

  /**
   * Land, deleting the remote branch too. Always acknowledged, as the teardown it ends in would
   * otherwise refuse: the merge lands the branch's commits (a squash leaves them looking unmerged),
   * and any uncommitted files were named on the Confirm button that was pressed.
   */
  protected land(): void {
    this.setLanding(false);
    this.api.land(this.wt().path, { ack: true, deleteRemote: true });
  }
}
