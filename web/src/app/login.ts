import { HttpClient, HttpErrorResponse, httpResource } from '@angular/common/http';
import { Component, ElementRef, afterRenderEffect, computed, inject, signal, viewChild } from '@angular/core';
import { AuthState } from './auth';

/** The whole page while signed out (main.ts starts it instead of the dashboard). */
@Component({
  selector: 'app-root',
  template: `
    <main>
      @if (auth.value(); as a) {
        <form (submit)="submit($event)">
          <h1>{{ setup() ? 'Set up Gyro' : 'Sign in to Gyro' }}</h1>
          @if (setup()) {
            <p id="code-help">Gyro printed a setup code where it runs, in its terminal or log.</p>
            <label for="code">Setup code</label>
            <input id="code" class="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required #codeInput
                   aria-describedby="code-help" [value]="code()" (input)="code.set($any($event.target).value)" />
          }
          <!-- Gives password managers a name to save the password under. -->
          <input type="text" name="username" value="gyro" autocomplete="username" readonly hidden />
          <label for="password">{{ setup() ? 'New password' : 'Password' }}</label>
          <input id="password" type="password" name="password" required #passwordInput
                 [autocomplete]="setup() ? 'new-password' : 'current-password'" [attr.minlength]="setup() ? a.minPassword : null"
                 [attr.aria-describedby]="setup() ? 'password-help' : null"
                 [value]="password()" (input)="password.set($any($event.target).value)" />
          @if (setup()) { <p id="password-help">At least {{ a.minPassword }} characters. Anyone who has it can run commands on this machine.</p> }
          <p class="error" role="alert">{{ error() }}</p>
          <button type="submit" class="btn primary" [disabled]="busy()">{{ busy() ? 'Signing in…' : setup() ? 'Set password' : 'Sign in' }}</button>
        </form>
      }
    </main>
  `,
  styles: `
    main { min-height: 100dvh; display: grid; place-items: center; padding: var(--space-4); }
    form { width: 100%; max-width: 320px; display: flex; flex-direction: column; gap: var(--space-2); }
    h1 { margin: 0 0 var(--space-3); font-size: 20px; font-weight: 600; }
    p { margin: 0; color: var(--ink-3); line-height: 1.45; }
    label { margin-top: var(--space-2); font-weight: 500; }
    /* 16px: iOS zooms the page into anything smaller. */
    input { width: 100%; height: 38px; padding: 0 10px; font-size: 16px; color: var(--ink); background: var(--ground-1); border: 1px solid var(--line-strong); border-radius: var(--radius-md); }
    .code { font-family: var(--font-mono); }
    .error { color: var(--danger-ink); }
    .error:empty { display: none; }
    .btn { height: 38px; margin-top: var(--space-3); justify-content: center; }
  `,
})
export class Login {
  private readonly http = inject(HttpClient);
  protected readonly auth = httpResource<{ state: AuthState; minPassword: number }>(() => '/api/auth');
  protected readonly setup = computed(() => this.auth.value()?.state === 'setup');
  protected readonly code = signal('');
  protected readonly password = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  private readonly codeInput = viewChild<ElementRef<HTMLInputElement>>('codeInput');
  private readonly passwordInput = viewChild<ElementRef<HTMLInputElement>>('passwordInput');

  constructor() {
    // Browsers ignore the autofocus attribute on a field added after the page loaded.
    afterRenderEffect(() => (this.codeInput() ?? this.passwordInput())?.nativeElement.focus());
  }

  protected submit(e: Event): void {
    e.preventDefault();
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    const password = this.password();
    const req = this.setup()
      ? this.http.post('/api/auth/setup', { code: this.code(), password })
      : this.http.post('/api/auth/login', { password });
    req.subscribe({
      next: () => location.reload(),
      error: (err: HttpErrorResponse) => {
        this.busy.set(false);
        this.error.set(err.error?.error ?? "Gyro didn't answer. Try again");
      },
    });
  }
}
