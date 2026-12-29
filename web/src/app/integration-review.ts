import { Component, computed, input, linkedSignal, output } from '@angular/core';
import { IntegrationReview } from './model';

/**
 * The semantic check after a rebase: what the base's incoming changes mean for this branch's work.
 * While its run waits, it asks its questions here (pick a suggested answer, write your own, or leave
 * it blank for Claude to decide) and Send continues the run; afterwards it shows what it found,
 * fixed and decided, until dismissed.
 */
@Component({
  selector: 'app-integration-review',
  template: `
    @let r = review();
    <section class="review" [class.ask]="waiting()" [attr.aria-label]="waiting() ? 'Questions about the rebase' : 'Integration review'">
      <header>
        <span class="label">{{ waiting() ? 'Claude needs your call' : 'After the rebase' }}</span>
        @if (!waiting()) { <button type="button" class="link" (click)="dismiss.emit()">dismiss</button> }
      </header>
      @if (r.summary) { <p class="summary">{{ r.summary }}</p> }

      @if (r.fixes.length) {
        <div class="group">
          <span class="sub">{{ r.commit ? 'Fixed, in ' + r.commit.short : waiting() ? 'Fixed so far (not committed yet)' : 'Fixed' }}</span>
          <ul>
            @for (f of r.fixes; track $index) {
              <li>{{ f.what }}@if (f.files.length) { <span class="files">{{ f.files.join(', ') }}</span> }</li>
            }
          </ul>
        </div>
      }
      @if (r.concerns.length) {
        <div class="group concerns">
          <span class="sub">Worth a look</span>
          <ul>@for (c of r.concerns; track $index) { <li>{{ c }}</li> }</ul>
        </div>
      }
      @if (r.decided.length && !waiting()) {
        <div class="group">
          <span class="sub">You decided</span>
          <ul>
            @for (d of r.decided; track $index) {
              <li>{{ d.question }} <span class="answer">{{ d.answer || 'left to Claude' }}</span></li>
            }
          </ul>
        </div>
      }

      @if (waiting()) {
        <form (submit)="$event.preventDefault(); send()">
          @for (q of r.questions; track q.id) {
            @let a = answers()[q.id] ?? '';
            <fieldset class="q">
              <legend>{{ q.question }}</legend>
              @if (q.context) { <p class="ctx">{{ q.context }}</p> }
              @if (q.options.length) {
                <div class="options" role="group" aria-label="Suggested answers">
                  @for (o of q.options; track $index) {
                    <button type="button" class="btn sm secondary" [attr.aria-pressed]="a === o" (click)="set(q.id, a === o ? '' : o)">{{ o }}</button>
                  }
                </div>
              }
              <textarea rows="2" [value]="a" (input)="typed(q.id, $event)" [disabled]="busy()"
                        [attr.aria-label]="'Answer: ' + q.question" placeholder="Your answer, or leave it blank for Claude to decide"
                        (keydown.control.enter)="send()"></textarea>
            </fieldset>
          }
          <div class="actions">
            <button type="submit" class="btn sm primary" [disabled]="busy()">{{ answered() ? 'Send answers' : 'Let Claude decide' }}</button>
            <button type="button" class="btn sm secondary" (click)="stop.emit()" [disabled]="busy()"
                    title="End the run here: the rebase stays, the review's fixes so far stay uncommitted, and nothing is pushed">Stop</button>
          </div>
        </form>
      }
    </section>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    .review { display: grid; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--ground-1); font-size: 12px; color: var(--ink-2); }
    .review.ask { border-color: var(--signal); background: var(--signal-soft); }
    header { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); }
    .ask .label { color: var(--signal-ink); }
    .summary { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
    .group { display: grid; gap: 2px; }
    .sub { font-weight: 600; color: var(--ink-3); }
    .concerns .sub { color: var(--signal-ink); }
    ul { margin: 0; padding-left: 18px; overflow-wrap: anywhere; }
    .files, .answer { display: block; color: var(--ink-3); font-size: 11px; }
    .files { font-family: var(--font-mono); }
    form { display: grid; gap: var(--space-3); }
    .q { display: grid; gap: var(--space-1); margin: 0; padding: 0; border: none; min-width: 0; }
    legend { padding: 0; margin-bottom: var(--space-1); font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
    .ctx { margin: 0; color: var(--ink-2); overflow-wrap: anywhere; }
    .options { display: flex; flex-wrap: wrap; gap: var(--space-1); }
    /* Suggested answers can run long: let them wrap instead of overflowing the panel. */
    .options .btn { height: auto; min-height: 24px; padding: 3px 8px; white-space: normal; text-align: left; line-height: 1.3; }
    textarea { font: inherit; padding: 4px 7px; color: var(--ink); background: var(--ground-0); border: 1px solid var(--line-strong); border-radius: var(--radius-sm); resize: vertical; min-height: 40px; max-height: 40vh; }
    textarea:focus-visible { outline: 2px solid var(--signal); outline-offset: 1px; }
    .actions { display: flex; gap: var(--space-2); }
    .link { background: none; border: none; padding: 0; color: var(--ink-3); font: inherit; font-size: 11px; cursor: pointer; }
    .link:hover { color: var(--ink); text-decoration: underline; }
  `,
})
export class IntegrationReviewPanel {
  readonly review = input.required<IntegrationReview>();
  /** The run is waiting on these questions: show the form. */
  readonly waiting = input(false);
  /** Answers are on their way (or something else is running here). */
  readonly busy = input(false);
  readonly answer = output<{ id: string; answer: string }[]>();
  readonly stop = output<void>();
  readonly dismiss = output<void>();

  /** Typed or picked answers by question id; a new round of questions starts empty. */
  protected readonly answers = linkedSignal<string, Record<string, string>>({
    source: () => this.review().questions.map((q) => q.id + '\u0000' + q.question).join('\u0001') + '#' + this.review().round,
    computation: () => ({}),
  });
  protected readonly answered = computed(() => Object.values(this.answers()).some((a) => a.trim()));

  protected set(id: string, value: string): void {
    this.answers.update((m) => ({ ...m, [id]: value }));
  }

  protected typed(id: string, e: Event): void {
    this.set(id, (e.target as HTMLTextAreaElement).value);
  }

  protected send(): void {
    if (this.busy()) return;
    const a = this.answers();
    this.answer.emit(this.review().questions.map((q) => ({ id: q.id, answer: (a[q.id] ?? '').trim() })));
  }
}
