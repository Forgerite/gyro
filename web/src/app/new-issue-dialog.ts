import { Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { boardResource } from './board-match';
import { NewIssueForm } from './new-issue';
import { DIALOG_DRAFT, NewIssueService } from './new-issue.service';

/** Write an issue for any project with a linked GitHub Project, in a modal (Alt+N). */
@Component({
  selector: 'app-new-issue-dialog',
  imports: [NewIssueForm],
  template: `
    <dialog #dlg aria-labelledby="nid-title" (close)="closed()" (mousedown)="backdrop($event)" (keydown)="$event.stopPropagation()">
      <div class="body">
        <header>
          <h2 id="nid-title">New issue</h2>
          <button type="button" class="btn ghost sm" (click)="issues.close(KEY)" aria-label="Close" title="Keeps what you've written (Esc)">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
          </button>
        </header>
        <label class="project">
          <span class="label">Project</span>
          <select autofocus [disabled]="issues.dialog().busy" (change)="pick($any($event.target).value)">
            @if (!ws()) { <option value="" disabled selected>Choose a project…</option> }
            @for (p of issues.projects(); track p.path) {
              <option [value]="p.path" [selected]="p.path === ws()?.path">{{ p.name }}</option>
            }
          </select>
        </label>
        @if (!issues.projects().length) {
          <p class="note">No open project has a GitHub Project linked. Link one under GitHub in a project's Overview.</p>
        }
        @if (ws(); as w) {
          @if (board.error(); as e) { <p class="note" role="alert">Couldn't load the board's columns: {{ e }}</p> }
          <app-new-issue [ws]="w" [columns]="columns()" [draftKey]="KEY" [modal]="true" [focusTitle]="!picked()" />
        }
      </div>
    </dialog>
  `,
  styles: `
    :host { display: contents; }
    dialog {
      width: min(640px, calc(100vw - 48px));
      padding: 0;
      border: 1px solid var(--line);
      border-radius: var(--radius-lg);
      background: var(--ground-1);
      color: var(--ink);
      box-shadow: var(--shadow-pop);
      overflow: hidden;
      font-size: 12px;
    }
    dialog::backdrop { background: rgba(0, 0, 0, 0.5); }
    /* Scrolls here, not on the dialog, so pressing its scrollbar isn't taken for the backdrop. */
    .body { display: grid; gap: var(--space-3); max-height: calc(100vh - 48px); box-sizing: border-box; overflow-y: auto; padding: var(--space-4) var(--space-5); }
    header { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
    h2 { margin: 0; font-size: 15px; font-weight: 600; }
    .project { display: grid; gap: 4px; }
    select { font: inherit; padding: 4px 7px; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 4px; }
    select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .note { margin: 0; color: var(--ink-3); }
  `,
})
export class NewIssueDialog {
  protected readonly issues = inject(NewIssueService);
  protected readonly KEY = DIALOG_DRAFT;
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  /** The picked project, while the modal is open: closed, it has no form and loads no board. */
  protected readonly ws = computed(() => {
    const path = this.issues.dialogPath();
    return this.issues.dialog().open ? (this.issues.projects().find((w) => w.path === path) ?? null) : null;
  });
  protected readonly board = boardResource(this.ws);
  protected readonly columns = computed(() => (this.board.board.hasValue() ? this.board.board.value().columns : []));

  /** A project was picked here, so the form appearing mustn't pull focus out of the dropdown. */
  protected readonly picked = signal(false);

  constructor() {
    effect(() => {
      const open = this.issues.dialog().open;
      const d = this.dlg().nativeElement;
      if (open && !d.open) d.showModal();
      else if (!open && d.open) d.close();
    });
  }

  protected pick(path: string): void {
    this.picked.set(true);
    this.issues.pickProject(path);
  }

  /** The close event comes late: by then the modal may be open again. */
  protected closed(): void {
    if (this.dlg().nativeElement.open) return;
    this.picked.set(false);
    this.issues.close(DIALOG_DRAFT);
  }

  /** Pressed on the dialog element itself, not its content: the backdrop. Not click, which also ends a text selection dragged out of a field. */
  protected backdrop(e: MouseEvent): void {
    if (e.target !== this.dlg().nativeElement) return;
    e.preventDefault(); // focus goes back where it was, not to what's under the pointer
    this.issues.close(DIALOG_DRAFT);
  }
}
