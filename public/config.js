// Where the backend lives. The UI is hosted on Vercel; the API runs on Render.
// When the page is served by the backend itself (Render or local dev), use same-origin.
(() => {
  const BACKEND = 'https://bingwadata.onrender.com';
  const h = location.hostname;
  const sameOrigin = h === 'localhost' || h === '127.0.0.1' || h.endsWith('.onrender.com');
  window.API_BASE = sameOrigin ? '' : BACKEND;
})();
