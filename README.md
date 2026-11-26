# Bingwa Sokoni bundle store

Customers pick a bundle, enter their number, and approve an M-PESA STK prompt sent through **PayHero**. They don't need an account. Admins reconcile payments at `/<ADMIN_PATH>`.

## Run locally
```bash
npm install
cp .env.example .env     # set PAYHERO_MOCK=true to try it without real payments
npm run dev              # http://localhost:3000, admin at http://localhost:3000/admin
```
If `DATABASE_URL` is not set, orders are stored in memory and are lost when the server restarts.

## Deploy to Render
1. Push this folder to GitHub, then in Render choose **New → Blueprint** and select the repo. `render.yaml` creates the web service and a Postgres database.
2. Set these environment variables: `ADMIN_PASSWORD`, `ADMIN_PATH` (pick something hard to guess), `PAYHERO_AUTH_TOKEN` (or `PAYHERO_API_USERNAME` + `PAYHERO_API_PASSWORD`) and `PAYHERO_CHANNEL_ID`.
3. The callback URL is built automatically: `https://<your-app>.onrender.com/api/payhero/callback/<CALLBACK_SECRET>`.

## How orders flow
| Status | Meaning |
|---|---|
| `pending` | STK prompt sent, waiting for PIN |
| `paid` | Money received but the bundle is **not yet marked delivered**. This is the admin's "Needs delivery" queue |
| `delivered` | Admin confirmed the bundle was sent |
| `failed` | Cancelled, timed out, wrong PIN, or the prompt could not be sent |
| `refunded` | Admin refunded the customer |

Payment confirmation comes from the PayHero callback. If the callback is late, the app also asks PayHero for the status (the customer page polls it, and the admin has a **Re-check** button).

## Editing offers
Edit `src/config.js`. Prices are enforced on the server. `window: [0, 19]` means the offer can only be bought from midnight to 7PM Kenya time.
