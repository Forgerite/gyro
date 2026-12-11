import { httpResource } from '@angular/common/http';
import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, ElementRef, afterRenderEffect, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';

/** A finished recording of a live run, as /api/recordings lists it. */
export interface Recording {
  id: string;
  /** When the run started. */
  at: number;
  /** How long it ran. */
  ms: number;
  frames: number;
  bytes: number;
  /** Distinct test titles seen. */
  tests: number;
}

/** One browser page of the run: frames are [t, offset, length], titles [t, title]; t is ms into the run. */
interface RecordedStream {
  id: string;
  start: number;
  end: number;
  frames: [number, number, number][];
  titles: [number, string][];
}

interface RecordingIndex {
  id: string;
  ms: number;
  streams: RecordedStream[];
}

/** Where a test starts, for the timeline's marks and the previous/next buttons. */
interface Chapter {
  t: number;
  title: string;
}

/** A suite or a test in the tree beside the video; `t` is when it first ran. */
interface TestNode {
  /** The full title for a test, the path with a trailing separator for a suite: unique either way. */
  key: string;
  name: string;
  t: number;
  test: boolean;
  children: TestNode[];
}

/** How the live hook (server/pw-live-hook.cjs) joins a test's title path. */
const SEP = ' › ';
const TREE_KEY = 'gyro.recording.tree';

/** The suites and tests of a run, in the order they first ran. */
function testTree(chapters: Chapter[]): TestNode[] {
  const root: TestNode[] = [];
  for (const c of chapters) {
    const segs = c.title.split(SEP);
    let level = root;
    segs.forEach((name, i) => {
      const test = i === segs.length - 1;
      const key = test ? c.title : segs.slice(0, i + 1).join(SEP) + SEP;
      let node = level.find((n) => n.key === key);
      if (!node) level.push((node = { key, name, t: c.t, test, children: [] }));
      level = node.children;
    });
  }
  return root;
}

/** The suite keys a test sits in, outermost first. */
const suitesOf = (title: string): string[] => {
  const segs = title.split(SEP);
  return segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join(SEP) + SEP);
};

const SPEEDS = [0.5, 1, 2, 4, 8];
/** "Previous" within this long of a test's start goes to the test before it. */
const RESTART_MS = 1500;
/** Frames fetched ahead of the playhead, per page, so playback doesn't wait on each one. */
const AHEAD = 8;

export const formatMs = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Index of the last entry at or before `t` (entries sorted by their first element), or -1. */
function at<T extends [number, ...unknown[]]>(list: T[], t: number): number {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid][0] <= t) (found = mid), (lo = mid + 1);
    else hi = mid - 1;
  }
  return found;
}

/** Plays back a recorded live run (see server/recordings.mjs), laid out like the live view. */
@Component({
  selector: 'app-recording-player',
  imports: [NgTemplateOutlet],
  template: `
    <div class="body">
      @if (showTree() && tree().length) {
        <nav class="tests" #tests aria-label="Tests in this run">
          <ng-container [ngTemplateOutlet]="branch" [ngTemplateOutletContext]="{ $implicit: tree() }" />
        </nav>
      }
      <div class="stage">
        @if (idx.hasValue()) {
          <div class="live" [class.multi]="view().length > 1">
            @for (s of view(); track s.id) {
              <figure [class.ended]="s.ended">
                @if (s.src) { <img [src]="s.src" [alt]="'Recorded browser page of ' + (s.title ?? 'a test')" /> }
                @else { <div class="blank">Opening the page…</div> }
                <figcaption [title]="s.title ?? ''">{{ s.title ?? 'Test' }}</figcaption>
              </figure>
            }
          </div>
        } @else if (idx.error()) {
          <div class="status" role="alert"><p>Couldn’t load this recording.</p></div>
        } @else {
          <div class="status" role="status"><p>Loading the recording…</p></div>
        }
      </div>
    </div>
    <ng-template #branch let-nodes>
      <ul>
        @for (n of nodes; track n.key) {
          <li>
            <button type="button" class="node" [class.test]="n.test" [class.current]="current().has(n.key)"
              [attr.aria-current]="n.test && current().has(n.key) ? 'true' : null"
              [attr.aria-label]="(n.test ? n.key : 'Suite ' + n.name) + ', at ' + fmt(n.t)"
              [title]="n.test ? n.key : n.name" (click)="seek(n.t)">
              <span class="name">{{ n.name }}</span><span class="at">{{ fmt(n.t) }}</span>
            </button>
            @if (n.children.length) {
              <ng-container [ngTemplateOutlet]="branch" [ngTemplateOutletContext]="{ $implicit: n.children }" />
            }
          </li>
        }
      </ul>
    </ng-template>
    <div class="controls">
      <button type="button" (click)="toggleTree()" [disabled]="!tree().length" [attr.aria-pressed]="showTree()"
        title="Show the tests in this run" aria-label="Tests list">☰</button>
      <button type="button" (click)="prev()" [disabled]="!chapters().length" title="Previous test" aria-label="Previous test">⏮</button>
      <button type="button" (click)="toggle()" [disabled]="!length()" [title]="playing() ? 'Pause' : 'Play'" [attr.aria-label]="playing() ? 'Pause' : 'Play'">{{ playing() ? '⏸' : '▶' }}</button>
      <button type="button" (click)="next()" [disabled]="!chapters().length" title="Next test" aria-label="Next test">⏭</button>
      <div class="track">
        <div class="marks">
          @for (c of chapters(); track $index) {
            <!-- Off the tab order: the tests list and previous/next reach every test from the keyboard. -->
            <button type="button" class="mark" tabindex="-1" [style.left.%]="pct(c.t)"
              [attr.aria-label]="c.title + ', at ' + fmt(c.t)"
              (mouseenter)="hover.set(c)" (mouseleave)="hover.set(null)" (click)="seek(c.t)"></button>
          }
        </div>
        @if (hover(); as h) {
          <div class="tip" role="tooltip" [style.left.%]="pct(h.t)" [style.transform]="'translateX(-' + pct(h.t) + '%)'">
            @for (seg of h.title.split(sep); track $index; let last = $last) {
              <span [class.leaf]="last">{{ seg }}</span>@if (!last) { <span class="sep" aria-hidden="true">›</span> }
            }
            <span class="at">{{ fmt(h.t) }}</span>
          </div>
        }
        <input type="range" min="0" [max]="length()" step="1" [value]="pos()" aria-label="Position"
          (input)="seek(+$any($event.target).value)" />
      </div>
      <span class="time">{{ fmt(pos()) }} / {{ fmt(length()) }}</span>
      <select aria-label="Playback speed" (change)="speed.set(+$any($event.target).value)">
        @for (s of speeds; track s) { <option [value]="s" [selected]="s === speed()">{{ s }}×</option> }
      </select>
    </div>
  `,
  styleUrl: './preview-pane.css',
})
export class RecordingPlayer {
  /** The worktree it was recorded in. */
  readonly path = input.required<string>();
  readonly recording = input.required<Recording>();

  protected readonly speeds = SPEEDS;
  protected readonly fmt = formatMs;
  protected readonly sep = SEP;

  /** The parent re-polls the list, handing over a fresh object for the same recording; only a new id is a new recording. */
  private readonly id = computed(() => this.recording().id);

  protected readonly idx = httpResource<RecordingIndex>(() => ({
    url: '/api/recordings/index',
    params: { path: this.path(), id: this.id() },
  }));
  private readonly streams = computed(() => (this.idx.hasValue() ? this.idx.value().streams : []));
  protected readonly length = computed(() => (this.idx.hasValue() ? this.idx.value().ms : 0));

  protected readonly pos = signal(0);
  protected readonly playing = signal(false);
  protected readonly speed = signal(1);

  protected readonly chapters = computed<Chapter[]>(() => {
    const all = this.streams()
      .flatMap((s) => s.titles.map(([t, title]) => ({ t, title })))
      .sort((a, b) => a.t - b.t);
    return all.filter((c, i) => i === 0 || c.title !== all[i - 1].title);
  });

  protected readonly tree = computed(() => testTree(this.chapters()));
  protected readonly showTree = signal(readTree());
  /** The mark under the pointer, for the tooltip. */
  protected readonly hover = signal<Chapter | null>(null);
  private readonly testsEl = viewChild<ElementRef<HTMLElement>>('tests');

  /** The pages up at the playhead: the open ones, or else those that closed last (dimmed, as live). */
  protected readonly view = computed(() => {
    const pos = this.pos();
    const len = this.length();
    const list = this.streams();
    let shown = list.filter((s) => s.start <= pos && (pos < s.end || s.end >= len));
    let ended = false;
    if (!shown.length) {
      const last = Math.max(-1, ...list.filter((s) => s.end <= pos).map((s) => s.end));
      shown = list.filter((s) => s.end === last);
      ended = true;
    }
    return shown.map((s) => {
      const f = at(s.frames, pos);
      const ti = at(s.titles, pos);
      return {
        id: s.id,
        ended,
        src: f < 0 ? null : this.frameUrl(s.frames[f]),
        title: (s.titles[Math.max(ti, 0)] ?? [0, null])[1],
      };
    });
  });

  /**
   * The tests on screen and the suites they sit in, one key per line. A string, so the tree
   * only re-renders when the set changes, not on every frame of playback.
   */
  private readonly currentKeys = computed(() =>
    [...new Set(this.view().filter((s) => s.title).flatMap((s) => [...suitesOf(s.title!), s.title!]))].join('\n'),
  );
  protected readonly current = computed(() => new Set(this.currentKeys().split('\n')));

  private readonly fetched = new Set<string>();

  constructor() {
    // A new recording starts from the top, playing.
    effect(() => {
      this.id();
      untracked(() => {
        this.pos.set(0);
        this.playing.set(false);
        this.fetched.clear();
      });
    });
    effect(() => {
      if (this.idx.hasValue() && this.length() > 0) untracked(() => this.playing.set(true));
    });

    // Fetch the next few frames of each page ahead of the playhead.
    effect(() => {
      const pos = this.pos();
      for (const s of this.streams()) {
        const i = at(s.frames, pos);
        for (const f of s.frames.slice(Math.max(i, 0), i + 1 + AHEAD)) {
          const url = this.frameUrl(f);
          if (this.fetched.has(url)) continue;
          this.fetched.add(url);
          new Image().src = url;
        }
      }
    });

    // Keep the running test in sight in the tests list, scrolling only the list itself.
    afterRenderEffect(() => {
      this.current();
      const box = this.testsEl()?.nativeElement;
      const el = box?.querySelector<HTMLElement>('.node.test.current');
      if (!box || !el) return;
      const b = box.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (r.top < b.top) box.scrollTop -= b.top - r.top;
      else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
    });

    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = 0;
      if (!this.playing()) return;
      const next = Math.min(this.length(), this.pos() + (now - last) * this.speed());
      last = now;
      this.pos.set(next);
      if (next >= this.length()) this.playing.set(false);
      else raf = requestAnimationFrame(tick);
    };
    effect(() => {
      if (!this.playing()) return;
      untracked(() => {
        last = performance.now();
        if (!raf) raf = requestAnimationFrame(tick);
      });
    });
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(raf));
  }

  protected toggle(): void {
    if (!this.playing() && this.pos() >= this.length()) this.pos.set(0);
    this.playing.update((p) => !p);
  }

  protected toggleTree(): void {
    this.showTree.update((v) => !v);
    try { localStorage.setItem(TREE_KEY, this.showTree() ? '1' : '0'); } catch { /* storage unavailable */ }
  }

  protected pct(t: number): number {
    return this.length() ? (t / this.length()) * 100 : 0;
  }

  protected seek(t: number): void {
    this.pos.set(Math.max(0, Math.min(this.length(), t)));
  }

  protected prev(): void {
    const before = this.chapters().filter((c) => c.t < this.pos() - RESTART_MS);
    this.seek(before.at(-1)?.t ?? 0);
  }

  protected next(): void {
    const after = this.chapters().find((c) => c.t > this.pos());
    if (after) this.seek(after.t);
  }

  private frameUrl([, o, n]: [number, number, number]): string {
    const q = new URLSearchParams({ path: this.path(), id: this.id(), o: String(o), n: String(n) });
    return `/api/recordings/frame?${q}`;
  }
}

/** Whether the tests list is open; open unless it was closed. */
function readTree(): boolean {
  try { return localStorage.getItem(TREE_KEY) !== '0'; } catch { return true; }
}
