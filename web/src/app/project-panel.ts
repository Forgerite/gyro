import { Component, computed, inject, input, output, signal } from '@angular/core';
import { AgoPipe } from './ago.pipe';
import { BaseSection } from './base-section';
import { BoardSection } from './board-section';
import { DashboardService } from './dashboard.service';
import { DevSection } from './dev-section';
import { GithubSection } from './github-section';
import { GyroSection } from './gyro-section';
import { NewSession, NewSessionForm } from './new-session';
import { NoxSection } from './nox-section';
import { NoxStartForm, NoxStarted } from './nox-start';
import { PullsSection } from './pulls-section';
import { WtFlags } from './wt-flags';
import { Workspace, Worktree, sessionState } from './model';

type Ring = 'working' | 'waiting' | 'failing' | 'ready' | 'idle';
import { OpenRequest } from './worktree-panel';

@Component({
  selector: 'app-project-panel',
  imports: [AgoPipe, BaseSection, BoardSection, DevSection, GithubSection, GyroSection, NewSessionForm, NoxSection, NoxStartForm, PullsSection, WtFlags],
  template: `
    @let p = ws();
    <header>
      <!-- One line, like a worktree's: the project's name and its shortcuts. -->
      <div class="head">
        <h2>{{ p.name }}</h2>
        <span class="acts">
          <button type="button" class="btn ghost sm" (click)="open.emit({ action: 'code' })" title="Open repo in VS Code (c)" aria-label="Open in VS Code" aria-keyshortcuts="c">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4" /></svg>
          </button>
          <button type="button" class="btn ghost sm" (click)="open.emit({ action: 'explorer' })" [title]="'Open folder: ' + p.path" aria-label="Open folder">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4.5v8h13v-6.5h-6.5l-1.5-1.5z" /></svg>
          </button>
        </span>
      </div>
      <div class="path" [title]="p.path">{{ p.path }}</div>
      <div class="facts-row">
        <span class="chip">{{ p.worktrees.length }} worktree{{ p.worktrees.length === 1 ? '' : 's' }}</span>
        @if (!p.closed) {
          @if (stats().busy) { <span class="chip busy-t">{{ stats().busy }} working</span> }
          @if (stats().waiting) { <span class="chip waiting-t">{{ stats().waiting }} on you</span> }
        }
        @if (stats().dirty) { <span class="chip dirty">{{ stats().dirty }} uncommitted</span> }
        @if (stats().unmerged) { <span class="chip">{{ stats().unmerged }} unmerged</span> }
        <span class="active">active {{ p.lastActivity | ago: now() }}</span>
      </div>
      <div class="actions">
        @if (!p.closed) {
          <button type="button" class="btn primary sm" (click)="showOverview(); newing.set(true)" [attr.aria-expanded]="newing()" title="Start a session in a new worktree">New session</button>
          @if (p.nox?.repo) {
            <button type="button" class="btn secondary sm" (click)="showOverview(); noxStarting.set(true); noxStarted.set(null)" [attr.aria-expanded]="noxStarting()"
                    title="Pick a Backlog issue and move it to Ready for Analysis, where Nox Lumos picks it up">Start Lumos ticket</button>
          }
        }
        @if (!p.closed && (!p.gyro || p.gyro.status === 'failed')) {
          <button type="button" class="btn secondary sm" (click)="showOverview(); gyroing.set(true)" [attr.aria-expanded]="gyroing()" title="Set the dev command, archive orphaned sessions, move the project onto Gyro's port leases, and turn on its Playwright reports">Convert to Gyro project</button>
        }
        <span class="spacer"></span>
        @if (p.closed) {
          <button type="button" class="btn secondary sm" (click)="closeProject.emit(false)" title="Show its worktrees and sessions again">Reopen project</button>
        } @else {
          <button type="button" class="btn ghost sm close-btn" (click)="closeProject.emit(true)" title="Collapse it, stop its dock terminals, move it to the end">Close project</button>
        }
      </div>
      @if (p.closed) {
        <p class="closed-note">
          Closed: collapsed at the end of the list and never shown as waiting on you.
          @if (liveElsewhere()) { {{ liveElsewhere() }} session{{ liveElsewhere() === 1 ? ' is' : 's are' }} still open outside the dock (Claude Desktop or another terminal); close {{ liveElsewhere() === 1 ? 'it' : 'them' }} there. }
        </p>
      }
    </header>

    <div class="tabs" role="tablist" aria-label="Project views">
      <button type="button" role="tab" id="pt-overview" aria-controls="pt-panel" [attr.aria-selected]="tab() === 'overview'" (click)="showOverview()">Overview</button>
      <button type="button" role="tab" id="pt-issues" [attr.aria-controls]="tab() === 'issues' ? 'pt-panel' : null" [attr.aria-selected]="tab() === 'issues'"
              [disabled]="!!issuesOff()" [title]="issuesOff() ?? 'Issues on ' + p.github!.project!.title" (click)="api.projectTab.set('issues')">Issues</button>
    </div>

    <div class="body" role="tabpanel" id="pt-panel" [attr.aria-labelledby]="'pt-' + tab()">
      @if (tab() === 'issues') {
        <app-board-section [ws]="p" [now]="now()" (pick)="pick.emit($event)" />
      } @else {
      @if (newing() && !p.closed) {
        <app-new-session [ws]="p" (started)="newing.set(false); started.emit($event)" (cancel)="newing.set(false)" />
      }
      @if (noxStarting() && !p.closed && p.nox?.repo) {
        <app-nox-start [ws]="p" (started)="onNoxStarted($event)" (cancel)="noxStarting.set(false)" />
      }
      @if (noxStarted(); as r) {
        <p class="started" role="status">
          #{{ r.number }} moved to {{ r.status }}@if (r.commentUrl) { with <a [href]="r.commentUrl" target="_blank" rel="noopener">your comment</a> }.
          Lumos picks it up shortly; it shows under Nox Lumos once it does.
          <button type="button" class="link" (click)="noxStarted.set(null)">dismiss</button>
        </p>
      }
      @if (!p.closed && (gyroing() || p.gyro)) {
        <app-gyro-section [ws]="p" [now]="now()" [(confirming)]="gyroing" (pick)="pick.emit($event)" />
      }
      <app-github-section [ws]="p" />
      <app-nox-section [ws]="p" [now]="now()" />
      <app-base-section [ws]="p" />
      <app-dev-section [ws]="p" />

      <section aria-labelledby="wt-h">
        <h3 id="wt-h">Worktrees</h3>
        <ul class="wts">
          @for (wt of p.worktrees; track wt.path) {
            @let s = wt.sessions[0];
            <li>
              <button type="button" class="wt" (click)="pick.emit(wt.path)">
                <span [class]="'ring sm ' + ringOf(wt)" role="img" [attr.aria-label]="ringLabel[ringOf(wt)]"></span>
                <span class="wt-name">
                  {{ wt.name }}
                  @if (wt.branch && wt.branch !== wt.name) { <span class="branch">{{ wt.branch }}</span> }
                </span>
                <app-wt-flags class="git" [git]="wt.git" [pr]="wt.pr" />
                <span class="age">{{ wt.lastActivity | ago: now() }}</span>
                <span class="sub">
                  @if (s) { {{ s.title }} } @else { <em>no session</em> }
                </span>
              </button>
            </li>
          }
        </ul>
      </section>

      @if (p.github && !p.closed) {
        <app-pulls-section [ws]="p" [now]="now()" (pick)="pick.emit($event)" />
      }
      }
    </div>
  `,
  styleUrl: './project-panel.css',
})
export class ProjectPanel {
  readonly ws = input.required<Workspace>();
  readonly now = input.required<number>();
  /** true = close the project, false = reopen it. */
  readonly closeProject = output<boolean>();
  /** Sessions still running outside the dock, which closing doesn't stop. */
  protected readonly liveElsewhere = computed(
    () => [...this.ws().worktrees.flatMap((w) => w.sessions), ...this.ws().loose].filter((s) => s.live).length,
  );
  readonly open = output<OpenRequest>();
  /** Drill into a worktree by path. */
  readonly pick = output<string>();
  /** A new worktree was created for a new session: select it and start claude there. */
  readonly started = output<NewSession>();
  /** The new-session form is open. */
  readonly newing = signal(false);
  /** The start-a-Lumos-ticket form is open. */
  readonly noxStarting = signal(false);
  /** What the last start did, until dismissed. */
  protected readonly noxStarted = signal<NoxStarted | null>(null);
  protected readonly api = inject(DashboardService);

  /** Why the Issues tab is disabled; null when it isn't. */
  protected readonly issuesOff = computed(() => {
    const p = this.ws();
    if (!p.github?.project) return 'Link a GitHub Project (under GitHub, in Overview) to see its issues';
    return p.closed ? 'Reopen the project to see its issues' : null;
  });
  /** The chosen tab carries over between projects; those that can't show Issues fall back to Overview. */
  protected readonly tab = computed(() => (this.issuesOff() ? 'overview' : this.api.projectTab()));

  /** The forms the header buttons open are in Overview. */
  protected showOverview(): void {
    this.api.projectTab.set('overview');
  }

  protected onNoxStarted(r: NoxStarted): void {
    this.noxStarting.set(false);
    this.noxStarted.set(r);
    this.api.boardChanged();
    this.api.refresh();
  }

  /** The Gyro conversion's confirmation is open. */
  readonly gyroing = signal(false);

  protected readonly stats = computed(() => {
    const c = { busy: 0, waiting: 0, dirty: 0, unmerged: 0 };
    for (const wt of this.ws().worktrees) {
      if (wt.git.dirty) c.dirty++;
      if (wt.git.unmerged) c.unmerged++;
      const st = sessionState(wt.sessions[0]);
      if (st === 'busy') c.busy++;
      else if (st === 'waiting') c.waiting++;
    }
    return c;
  });


  /** The row's StateRing, as on the worktree's own panel: waiting and working first, then failing, then ready, else idle. */
  protected ringOf(w: Worktree): Ring {
    const state = this.api.worktreeState(w);
    if (state === 'busy') return 'working';
    if (state === 'waiting') return 'waiting';
    if (w.pr?.checks === 'fail' || w.work?.plan?.badges.includes('blocked')) return 'failing';
    const stage = w.work?.plan?.stage;
    if (stage === 'ready-to-ship' || stage === 'ready-to-land' || stage === 'done') return 'ready';
    return 'idle';
  }
  protected readonly ringLabel: Record<Ring, string> = {
    working: 'Claude is working', waiting: 'Waiting on you', failing: 'Failing or blocked', ready: 'Ready', idle: 'Idle',
  };
}
