export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The shell of every page: grass-ds styles and a centred column. `title` is trusted (a literal), `body` is built by the caller. */
export const page = (title: string, body: string, userLabel?: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/assets/grass.css"><style>ul{list-style:none;padding:0}main{padding-top:2rem;padding-bottom:4rem}nav{display:flex;justify-content:space-between;align-items:center;padding:.75rem 1.5rem;border-bottom:var(--gr-border-width,1px) solid currentColor}nav a{display:flex;align-items:center}nav img{height:2.5rem;width:auto}</style><nav><a href="/"><img src="/assets/garmr-logo.png" alt="Garmr"></a>${userLabel ? `<span>${escapeHtml(userLabel)}</span>` : ""}</nav><main class="gr-container gr-stack">${body}</main></html>`;
