import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { tap } from 'rxjs';

/** What GET /api/auth says about this browser: signed in, or what the login page has to ask for. */
export type AuthState = 'in' | 'login' | 'setup';

/** With no answer (the API is down or restarting) the dashboard opens anyway and says so itself. */
export async function authState(): Promise<AuthState> {
  try {
    const { state } = await (await fetch('/api/auth')).json();
    return state === 'login' || state === 'setup' ? state : 'in';
  } catch {
    return 'in';
  }
}

export async function signOut(): Promise<void> {
  const res = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
  if (!res?.ok) throw new Error("Couldn't sign out: Gyro didn't answer");
  location.reload();
}

/** The login ended while the dashboard was open: reload, which lands on the login page. */
export const signedOut: HttpInterceptorFn = (req, next) =>
  next(req).pipe(tap({
    error: (e: unknown) => {
      if (e instanceof HttpErrorResponse && e.status === 401 && e.error?.login) location.reload();
    },
  }));
