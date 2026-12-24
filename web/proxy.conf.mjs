// The API port comes from scripts/worktree-ports.mjs via scripts/dev.mjs.
const target = `http://127.0.0.1:${process.env.GYRO_API_PORT ?? 4317}`;

export default {
  // xfwd marks these as passed on, so the API asks for a login instead of trusting them as local calls.
  '/api': { target, secure: false, ws: true, xfwd: true },
};
