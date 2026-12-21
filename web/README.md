# Arni web chat

Browser client for the account chat. It is deployed separately from the API.

## `chat.arnion.kz`

Pushes to `main` that change `web/` run `.github/workflows/deploy-chat-arnion.yml`:

1. `npm ci && npm run build` with `VITE_API_ORIGIN=https://api.arnion.ru`
2. `rsync` `dist/` to `/var/www/16_arnion/data/www/chat.arnion.kz`

nginx serves `index.html` for unknown paths. The deploy key is limited to that directory. Repository secrets:

- `CHAT_ARNION_SSH_KEY`
- `CHAT_ARNION_SSH_HOST`
- `CHAT_ARNION_SSH_USER`

Manual run: Actions → Deploy chat.arnion.kz → Run workflow.

Public host: `https://chat.arnion.kz`

## `chat-staging.arnion.kz`

A pull request that changes `web/` runs `.github/workflows/deploy-chat-staging.yml`. It builds the PR head the same way and puts it on `https://chat-staging.arnion.kz`. There is one staging host, so the newest push wins. Production is not touched.

- Staging uses the production API and real accounts, balances and chats. Do not pay from staging.
- `https://chat-staging.arnion.kz/build.txt` shows the branch, PR and commit that are live there.
- `robots.txt` on staging disallows indexing.
- Sign-in comes back to staging because the chat passes `?return=<its origin>` to `/api/web/auth/*/start`. The API accepts only an origin listed in `WEB_APP_ORIGIN`.

Setup, once (server steps for whoever runs the server: [`deploy/web-chat/staging-server.md`](../deploy/web-chat/staging-server.md)):

1. DNS `chat-staging.arnion.kz` → the same server. Add an nginx site with its own directory, for example `/var/www/16_arnion/data/www/chat-staging.arnion.kz`. Copy the `chat.arnion.kz` rules: SPA fallback to `index.html` and `/healthz` returning `ok`. Add a TLS certificate.
2. Add a separate deploy key, limited to the staging directory. Store it in the repository secrets `CHAT_STAGING_SSH_KEY`, `CHAT_STAGING_SSH_HOST` and `CHAT_STAGING_SSH_USER`.
3. On Vercel, set `WEB_APP_ORIGIN=https://chat.arnion.kz,https://chat-staging.arnion.kz`. Production must stay first, because the desktop sign-in and the default redirect use the first entry.

Until the secrets exist, the workflow skips the deploy with a notice instead of failing.

Manual run for any branch: Actions → Deploy chat-staging.arnion.kz → Run workflow → ref.

Build-time variable:

```
VITE_API_ORIGIN=https://api.arnion.ru
```

## API environment

Set these on the existing Vercel project. The browser calls `https://api.arnion.ru`.

```
WEB_APP_ORIGIN=https://chat.arnion.kz
API_PUBLIC_ORIGIN=https://api.arnion.ru
BILLING_WEBHOOK_SECRET=
BILLING_WEBHOOK_IP_ALLOWLIST=
BILLING_CHECKOUT_BASE_URL=
BILLING_CHECKOUT_PRODUCT_TOPUP=
BILLING_CHECKOUT_EMAIL_SECRET=
YANDEX_OAUTH_CLIENT_ID=
YANDEX_OAUTH_CLIENT_SECRET=
GOOGLE_OAUTH_CLIENT_ID=
GOOGLE_OAUTH_CLIENT_SECRET=
GOOGLE_DESKTOP_CLIENT_ID=
```

`GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` come from a Google Cloud OAuth client of type "Web application". `GOOGLE_DESKTOP_CLIENT_ID` is the separate "Desktop app" client the editor uses; leave it empty until the editor ships Google sign-in. The exchange accepts a Google token only when it was issued to one of these two clients.

Register both callback URLs on the Yandex and VK apps:

- `https://api.arnion.ru/api/web/auth/yandex/callback`
- `https://api.arnion.ru/api/web/auth/vk/callback`

Register `https://api.arnion.ru/api/web/auth/google/callback` as an authorized redirect URI on the Google web client.

Apply `deploy/web-chat/20261101-web-chat.sql` once to the existing Postgres before the API deployment starts writing chats.

`VK_CLIENT_ID` is already used by the desktop exchange.

## Web search

Set these server-side variables in the Vercel Production environment for Exa Lite.

```
WEB_SEARCH_PROVIDER=exa
EXA_API_KEY=
```

To switch to Yandex Search API, set `WEB_SEARCH_PROVIDER=yandex`, `YANDEX_SEARCH_API_KEY`, and `YANDEX_SEARCH_FOLDER_ID`. Existing Yandex configurations also work with `WEB_SEARCH_PROVIDER` unset. Set `WEB_SEARCH_PROVIDER=off` to disable search. A missing key or unknown provider also disables search. Each request uses only the configured provider.

Redeploy the API in Vercel after changing these variables. The Coolify frontend works with either provider. Both providers return titles, URLs and snippets through the same chat flow for free OpenRouter models and Bedrock.
