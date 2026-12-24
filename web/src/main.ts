import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { authState } from './app/auth';
import { Login } from './app/login';

/** Gyro was called ccdb: keep the layout and tabs saved under the old key names. */
function migrateStorage() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('ccdb.')) continue;
      const next = `gyro.${key.slice('ccdb.'.length)}`;
      if (localStorage.getItem(next) === null) localStorage.setItem(next, localStorage.getItem(key)!);
      localStorage.removeItem(key);
    }
  } catch { /* storage unavailable */ }
}

migrateStorage();
// Signed out, only the login page starts: nothing of the dashboard loads or polls behind it.
authState()
  .then((state) => bootstrapApplication(state === 'in' ? App : Login, appConfig))
  .catch((err) => console.error(err));
