import { Component, ElementRef, afterNextRender, computed, effect, inject, input, linkedSignal, output, untracked, viewChild } from '@angular/core';
import { FormField, form, maxLength, readonly } from '@angular/forms/signals';
import { DashboardService } from './dashboard.service';
import { Board, Workspace } from './model';
import { ISSUE_SECTIONS, NewIssueService } from './new-issue.service';

/**
 * Write an issue: it's opened in the linked repo and put on the linked GitHub Project. The form
 * stays open afterwards, so several can be added in a row. Used in the Issues tab and the modal.
 */
@Component({
  selector: 'app-new-issue',
  imports: [FormField],
  template: `
    @let d = draft();
    <form class="editor" aria-label="New issue" (submit)="$event.preventDefault(); create()" (keydown.control.enter)="$event.preventDefault(); create()">
      @if (!modal()) { <h3>New issue</h3> }
      <label class="field">
        <span class="lbl">Title</span>
        <input #title type="text" [formField]="f.title" autocomplete="off" />
      </label>
      <p class="help">Markdown works in these. Any you leave empty are left out of the description.</p>
      @for (s of sections; track s.key) {
        <label class="field">
          <span class="q">{{ s.label }}</span>
          <textarea [formField]="f[s.key]" rows="3"></textarea>
        </label>
      }
      @if (options().length) {
        <label class="field">
          <span class="lbl">Column</span>
          <select [formField]="f.status">
            @for (o of options(); track o.value) { <option [value]="o.value">{{ o.name }}</option> }
          </select>
        </label>
      }
      <p class="help">Opened in {{ ws().github?.repo }} as you, and added to {{ ws().github?.project?.title }}.</p>

      <div role="status">
        @if (d.created; as c) {
          <p class="help">
            Created <a [href]="c.url" target="_blank" rel="noopener">#{{ c.number }}</a>@if (c.status) { in {{ c.status }}}.
            @if (c.entryId; as id) { <button type="button" class="link" (click)="openEntry(c.path, id)">open it here</button> }
          </p>
          @if (c.warning) { <p class="help bad">{{ c.warning }}</p> }
        }
      </div>
      @if (d.error) { <p class="err" role="alert">{{ d.error }}</p> }

      <div class="actions">
        <span class="spacer"></span>
        <button type="button" class="link" (click)="close()" title="Keeps what you've written (Esc)">close</button>
        <button type="submit" class="cta" [disabled]="d.busy || !model().title.trim()" title="Ctrl+Enter">{{ d.busy ? 'Creating…' : 'Create issue' }}</button>
      </div>
    </form>
  `,
  styleUrl: './github-section.css',
  styles: `
    h3 { margin: 0 0 2px; }
    textarea, select { font: inherit; padding: 4px 7px; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 4px; }
    textarea { resize: vertical; min-height: 44px; max-height: 50vh; }
    textarea:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    :host(.modal) .editor { padding: 0; border: none; background: none; }
    .q { font-weight: 600; color: var(--text-2); }
  `,
  host: { '(keydown.escape)': 'close()', '[class.modal]': 'modal()' },
})
export class NewIssueForm {
  readonly ws = input.required<Workspace>();
  /** The board's columns, once it has loaded. */
  readonly columns = input.required<Board['columns']>();

  /** Which saved draft to edit; the project's own if not given. */
  readonly draftKey = input<string>();
  /** Shown in the modal, which has its own title and frame. */
  readonly modal = input(false);
  /** Start in the title field. */
  readonly focusTitle = input(true);

  readonly closed = output<void>();

  protected readonly api = inject(DashboardService);
  private readonly issues = inject(NewIssueService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly title = viewChild<ElementRef<HTMLInputElement>>('title');

  protected readonly sections = ISSUE_SECTIONS;
  private readonly key = computed(() => this.draftKey() ?? this.ws().path);
  protected readonly draft = computed(() => this.issues.draft(this.key()));

  /** The form's text. It follows the saved draft (another one, or this one cleared), and the effect below saves edits to it. */
  private readonly saved = computed(() => this.draft().text);
  protected readonly model = linkedSignal(() => this.saved());
  protected readonly f = form(this.model, (p) => {
    readonly(p.title, () => this.draft().busy);
    for (const { key } of ISSUE_SECTIONS) readonly(p[key], () => this.draft().busy);
    maxLength(p.title, 256);
  });

  /** The column the server picks when none is chosen comes first, as ''. */
  protected readonly options = computed(() => {
    const cols = this.columns().filter((c) => c.id !== null);
    const first = cols.find((c) => !c.done);
    if (!first) return cols.length ? [{ value: '', name: 'No status' }, ...cols.map((c) => ({ value: c.id!, name: c.name }))] : [];
    return [{ value: '', name: first.name }, ...cols.filter((c) => c !== first).map((c) => ({ value: c.id!, name: c.name }))];
  });

  constructor() {
    afterNextRender(() => {
      if (this.focusTitle()) this.title()?.nativeElement.focus();
    });
    effect(() => {
      this.model();
      untracked(() => this.save());
    });
  }

  private save(): void {
    const text = this.model();
    if (text !== this.draft().text) this.issues.patch(this.key(), { text });
  }

  protected create(): void {
    const key = this.key();
    const { path, github } = this.ws();
    if (!github) return;
    // Save what's on screen now: the effect that does it may not have run since the last keystroke.
    this.save();
    this.issues.create(key, path, github, () => {
      // Back to the title for the next one, unless you've moved on (to a terminal, say).
      const at = document.activeElement;
      if (this.key() === key && (!at || at === document.body || this.host.nativeElement.contains(at))) this.title()?.nativeElement.focus();
    });
  }

  protected close(): void {
    this.issues.close(this.key());
    this.closed.emit();
  }

  /** Read the new issue in the detail panel, which the modal would cover. */
  protected openEntry(path: string, id: string): void {
    if (this.modal()) this.close();
    this.api.entry.set({ path, id });
  }
}
