import { HttpClient } from '@angular/common/http';
import { Service, computed, inject, signal } from '@angular/core';
import { DashboardService } from './dashboard.service';
import { CreatedIssue, GithubLink } from './model';

/** The parts of an issue's description, in order. Each label is the form's field and the description's heading. */
export const ISSUE_SECTIONS = [
  { key: 'today', label: 'How does the software behave today?' },
  { key: 'problem', label: 'Why is that insufficient?' },
  { key: 'wanted', label: 'How should the software behave?' },
  { key: 'suggestions', label: 'Suggestions for achieving this' },
] as const;

/** What's typed in the form. `status` is a Status option id; '' is the board's first unfinished column. */
export interface IssueText extends Record<(typeof ISSUE_SECTIONS)[number]['key'], string> {
  title: string;
  status: string;
}

/** The issue's description (markdown): each section that was filled in, under its heading. */
function describe(text: IssueText): string {
  // Only blank lines go from the start: trimming the first line's indent would nest the rest of an indented list.
  return ISSUE_SECTIONS.map(({ key, label }) => ({ label, answer: text[key].replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd() }))
    .filter(({ answer }) => answer)
    .map(({ label, answer }) => `## ${label}\n\n${answer}`)
    .join('\n\n');
}

export interface IssueDraft {
  /** The form is open. Closing it keeps the text. */
  open: boolean;
  text: IssueText;
  busy: boolean;
  error: string | null;
  /** The last issue created, and the project it's in, until the form closes. */
  created: (CreatedIssue & { path: string }) | null;
}

/** The modal's draft. It isn't tied to a project: its text stays when you pick another one. */
export const DIALOG_DRAFT = 'dialog';

/** Alt+N opens the new-issue modal from anywhere; the terminal has to let it through. (AltGr reports Ctrl+Alt.) */
export function isNewIssueKey(e: KeyboardEvent): boolean {
  return e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === 'n';
}

const EMPTY: IssueDraft = {
  open: false,
  text: { title: '', today: '', problem: '', wanted: '', suggestions: '', status: '' },
  busy: false, error: null, created: null,
};

/**
 * The new-issue forms' state: a draft per project path for the Issues tab, and DIALOG_DRAFT for the
 * modal. It outlives the forms, which go away when they close, a board entry opens, or another tab
 * or project is picked: text isn't lost, the tab's can't end up in another project's repo, and a
 * create still running can't be sent twice.
 */
@Service()
export class NewIssueService {
  private readonly http = inject(HttpClient);
  private readonly api = inject(DashboardService);
  private readonly drafts = signal<Record<string, IssueDraft>>({});

  /** The modal's draft; `open` says whether the modal is. */
  readonly dialog = computed(() => this.draft(DIALOG_DRAFT));
  /** The project the modal's issue is for; null until one is picked. */
  readonly dialogPath = signal<string | null>(null);

  draft(key: string): IssueDraft {
    return this.drafts()[key] ?? EMPTY;
  }

  patch(key: string, change: Partial<IssueDraft>): void {
    this.drafts.update((d) => ({ ...d, [key]: { ...(d[key] ?? EMPTY), ...change } }));
  }

  /** Projects an issue can be created for: open ones with a linked GitHub Project, by name. */
  readonly projects = computed(() =>
    (this.api.snapshot()?.workspaces ?? []).filter((w) => w.github?.project && !w.closed).sort((a, b) => a.name.localeCompare(b.name)),
  );

  /**
   * Open the modal on project `context` (what you're looking at), or the last one used if that can't
   * take issues. An unfinished issue comes back with the project it was being written for.
   */
  openDialog(context: string | null): void {
    const { text, busy } = this.dialog();
    const unfinished = busy || [text.title, ...ISSUE_SECTIONS.map(({ key }) => text[key])].some((t) => t.trim());
    if (context && (!unfinished || !this.dialogPath()) && this.projects().some((w) => w.path === context)) this.pickProject(context);
    this.patch(DIALOG_DRAFT, { open: true });
  }

  /** Point the modal's issue at another project. Its column goes: they belong to the board. */
  pickProject(path: string): void {
    const { text, busy } = this.dialog();
    if (busy || path === this.dialogPath()) return;
    this.dialogPath.set(path);
    this.patch(DIALOG_DRAFT, { text: { ...text, status: '' } });
  }

  /** Close a form, keeping its text. The result of a create still running shows when it's next opened. */
  close(key: string): void {
    if (this.draft(key).open) this.patch(key, { open: false, error: null, created: null });
  }

  /** Create draft `key`'s issue in the project's linked repo and put it on its linked board. `done` runs if it worked. */
  create(key: string, path: string, { repo, project }: GithubLink, done: () => void): void {
    const { text, busy } = this.draft(key);
    if (busy || !project || !text.title.trim()) return;
    this.patch(key, { busy: true, error: null, created: null });
    const body = { path, repo, project: `${project.owner}/${project.number}`, title: text.title, body: describe(text), status: text.status };
    this.http.post<CreatedIssue>('/api/github/issues/create', body).subscribe({
      next: (created) => {
        // Ready for the next one, in the same column.
        this.patch(key, { busy: false, created: { ...created, path }, text: { ...EMPTY.text, status: text.status } });
        this.api.boardChanged();
        done();
      },
      error: (e) => this.patch(key, { busy: false, error: e.error?.error ?? e.message }),
    });
  }
}
