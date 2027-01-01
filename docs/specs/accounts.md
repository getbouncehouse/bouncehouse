# Accounts

> - Owns parent sign-in in `server/`: the page and Cloudflare Worker at `https://bouncehou.se`, who counts as one account, and what may share that address.
> - What an adult does once signed in is `docs/specs/family-data.md`.

## Sign-in

A parent signs in with Google, Apple, Microsoft or an emailed code; there are no passwords. [pgstencil](https://github.com/diffplug/pgstencil) runs the sign-in flows and owns the database schema, on Postgres reached through Hyperdrive.

- **Must keep one account per email address**, whichever button is pressed. A provider whose word on the address is not enough is joined only after an emailed code.
- **Never open an account on an address a provider has not verified.** Microsoft marks one verified with the `xms_edov` claim, which its app registration has to request.
- **Must set both secrets of a provider or neither.** Its button shows when both are set; with only one, all sign-in fails.
- **Must bound the guesses at an address, not only at a code.** A code is 6 digits, ends after 3 wrong guesses or 10 minutes, and is replaced by the next one; an address is sent at most 20 in the day that starts with its first, so that day's guesses have a 60 in a million chance. `authPolicy` sets the length; pgstencil enforces the rest.
- **Never put the code in the email's subject or preview line.** A locked phone shows both, and a child may be holding it.
- **Never use a sign-in as proof of age.** Children have these accounts too.

Source of truth: `authPolicy` in `server/worker/policy.ts`; `signInEmail` in `server/worker/sign-in-email.ts`; `app` in `server/worker/app.ts`; `App` in `server/src/App.tsx`.

## The address

- **Must refuse a request that changes something unless its `Origin` is exactly `https://bouncehou.se`.** A browser attaches the login to requests from a subdomain such as the retro player's, so a new route needs the check the others have. A computer's routes are the exception: they read a token it sends in `Authorization`, and never a cookie.
- **Never serve anything a household uploads or shares from `bouncehou.se` itself**: a page there could act as the signed-in parent.
- **Must keep cookies host-only**, so no subdomain receives or replaces them.
- **Never log requests**: a provider's callback address carries a sign-in code.
- **Must put a code of ours after `#` in a link**, where a browser sends it to nobody, and carry it through signing in for this tab alone.

Source of truth: `app` in `server/worker/app.ts`; `takeErrand` in `server/src/errand.ts`; `server/wrangler.jsonc`; `server/test/worker.test.ts`.

## Deploying

Run the **Server production** workflow from `main`: `gh workflow run server-production.yml --ref main`. It tests, waits for an admin's approval, backs up the database, migrates, deploys, checks what is live, and tags the commit `server/` and the date.

- **Must deploy only by the workflow**, so the newest `server/` tag is what is live.
- **Must tag only what the live check passed, and never move or delete a tag.** The tag job can be rerun alone.
- **Never deploy a commit that lacks an earlier deployment**: it would withdraw the newest update (`docs/specs/release.md` -> "Update manifest"). Undo a change by reverting it on `main`.
- **Must keep each migration working with the Worker before it**, which stays if the deploy fails.
- **Must encrypt a backup, and restore it from the encrypted copy, before migrating.** It is an artifact of the run for 30 days, which anyone can download, so its key must be post-quantum. It holds Postgres only, not the families' Durable Objects.
- **Never edit or remove a deployed Durable Object migration** in `server/wrangler.jsonc`.
- **Never recreate the database under the families' Durable Objects.** Each is named by its family's number in Postgres, and a number given again would open an old family.
- **Must keep Hyperdrive's query caching off**, or a revoked login keeps working.
- **Must give migrations Neon's direct connection string**, never the pooled one.
- **Must replace Apple's client secret before 180 days**: it is a signed token, made by `server/scripts/apple-secret.mjs`, and Apple sign-in stops when it expires. Microsoft's expires too, on the date chosen when it was made.

Source of truth: `.github/workflows/server-production.yml`; `preflight` and `smoke` in `server/scripts/production.mjs`; `backup` in `server/scripts/production-backup.mjs`; `recordDeployment` in `server/scripts/production-tag.mjs`.

### One-time setup

- **The Worker's secrets**, set with `wrangler secret put` and never in GitHub: `AUTH_SECRET`, `HISTORY_SECRET`, `POSTMARK_SERVER_TOKEN`, and `<PROVIDER>_CLIENT_ID` and `<PROVIDER>_CLIENT_SECRET` for each provider. A provider's callback is `https://bouncehou.se/api/auth/callback/<provider>`. **Never change `HISTORY_SECRET`, and must keep it in a password manager**: no family's history opens without it (`docs/specs/family-data.md` -> "Who can read it").
- **The Cloudflare account's `workers.dev` name**, `bouncehouse`: Cloudflare refuses a Worker with a Durable Object until the account has one. Nothing is served there.
- **The `server-production` environment** admits only `main` and needs an admin's approval, which admins can't bypass. Its secrets are `DATABASE_URL`; `CLOUDFLARE_API_TOKEN`, which may edit Workers and the `bouncehou.se` zone's routes, and read Hyperdrive; and `BACKUP_AGE_IDENTITY`, from `age-keygen -pq`. **Must keep that key in a password manager too**: GitHub never shows it again, and no backup opens without it.
- **The `server-release-tag` environment** admits only `main`. It holds the tagger App's `SERVER_TAG_APP_CLIENT_ID` variable and `SERVER_TAG_APP_PRIVATE_KEY` secret.
- **The tagger**, a private GitHub App with Contents write, installed on this repository alone. **Must let it past the rule on creating `server/` tags and no other**, and never let GitHub Actions or the bot past any.
