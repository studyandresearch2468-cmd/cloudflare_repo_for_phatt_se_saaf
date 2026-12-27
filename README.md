# Phatt Se Saaf

Privacy-first text to PDF. The PDF is made in the visitor's own browser; anything kept is erased on a timer.

This repository is what Cloudflare deploys:

- `public/` is the website (served as static assets, free and unlimited).
- `worker.js` is the small optional AI step (`/api/config`, `/api/draft`) that uses Cloudflare Workers AI.
- `wrangler.jsonc` ties them together. Request logging is switched off on purpose.

Build command: none. Deploy command: `npx wrangler deploy`.

Deployed with Cloudflare Workers Builds from the main branch.
