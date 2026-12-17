export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The shell of every page: grass-ds styles and a centred column. `title` is trusted (a literal), `body` is built by the caller. */
export const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/assets/grass.css"><style>ul{list-style:none;padding:0}nav{border-bottom:var(--gr-border-width,1px) solid currentColor;padding:.75rem 0}nav a{font-weight:700;font-size:1.25rem;text-decoration:none}</style><nav><div class="gr-container"><a href="/">Garmr</a></div></nav><main class="gr-container gr-stack">${body}</main></html>`;
