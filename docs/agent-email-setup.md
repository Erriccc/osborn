# Agent email: owner setup (#469)

The agent drafts an email, reads it back, and sends it only after the user's very next turn (spoken or typed) is a whole yes (`agent/src/mail.ts`). Two backends sit behind that one send path. Everything below is for the owner: only you can create these accounts. Secrets go in `agent/.env` on the machine that runs the agent (local), or the Fly machine's secrets; never in the repo or an issue.

## A. Own-domain address (Resend): works today, no review

1. Go to resend.com, sign up, open **Domains** → **Add Domain**. Use a subdomain such as `mail.<your domain>`.
2. Resend shows DNS records (SPF `TXT`, DKIM `CNAME`/`TXT`, optional `MX`). Add each at your DNS host exactly as shown. Click **Verify**; wait until the status is **Verified**.
3. Open **API Keys** → **Create API Key**, permission **Sending access**, domain = the one above. Copy the key (shown once).
4. Set on the agent machine:
   - `RESEND_API_KEY=<the key>`
   - `OSBORN_MAIL_DOMAIN=mail.<your domain>`
   - `OSBORN_MAIL_HANDLE=osborn` (optional; the part before the `@`)
   - `OSBORN_MAIL_REPLY_TO=<the user's own address>` (optional; replies go there)
5. Restart the agent. Say "email me a test": the read-back names `osborn@mail.<your domain>`; answer "yes".

Free tier: 3,000 mails a month, 100 a day. The agent itself stops at 10 sends an hour.

**This install:** `updates.voice-native.com` is verified on Resend (DKIM `resend._domainkey.updates`, SPF via
`rsend.updates` / `send.updates`, GoDaddy DNS, region us-east-1), so the From address is
`osborn@updates.voice-native.com`. It is a sending domain only — receiving is not enabled — so set
`OSBORN_MAIL_REPLY_TO` to an address that can take replies, or they go nowhere.

For cloud machines the value has to be on the frontend host (Railway) too, not only in a local `.env`:
the keys are forwarded from there by `PLATFORM_FORWARD_KEYS` (frontend/src/lib/platform-env.ts), and a key
absent from the host env is simply skipped.

## B. The user's own Gmail (`gmail.send` only): needs Google verification

1. console.cloud.google.com → create a project → **APIs & Services** → **Library** → enable **Gmail API**.
2. **OAuth consent screen** (Google Auth Platform → Branding/Audience): User type **External**; app name, support email, logo, home page and privacy policy URLs on our domain; add the authorized domain.
3. **Data Access** → **Add or remove scopes** → add only `https://www.googleapis.com/auth/gmail.send` (a "sensitive" scope: verification, no yearly CASA security assessment).
4. **Clients** → **Create client** → type **Web application**; add the redirect URI of the connect page once it exists (not built yet; see below).
5. Copy the client ID and secret. Set `GOOGLE_MAIL_CLIENT_ID` and `GOOGLE_MAIL_CLIENT_SECRET`.
6. **Audience** → **Publish app**, then **Prepare for verification**: submit the justification ("the user dictates a message and confirms it aloud before it is sent"), a demo video of the consent screen and the send, and the domain ownership proof. Until Google verifies, the app is capped at 100 test users and, in Testing mode, refresh tokens expire after 7 days.
7. Each user's refresh token and address go in `GMAIL_REFRESH_TOKEN` and `GMAIL_ADDRESS`. For your own account before the connect page exists, get the token once with Google's OAuth Playground (gear icon → use your own client ID and secret → scope `gmail.send` → authorize → exchange for tokens → copy the refresh token).

`OSBORN_MAIL_BACKEND=gmail|resend` forces one; unset, Gmail is used when connected, else the own-domain address.

## C. Outlook (`Mail.Send`): not built yet

1. entra.microsoft.com → **App registrations** → **New registration**; account type **any organizational directory and personal Microsoft accounts**; redirect URI (Web) of the connect page.
2. **API permissions** → **Microsoft Graph** → **Delegated** → `Mail.Send` (and `offline_access`).
3. **Certificates & secrets** → **New client secret**; copy the value.
4. **Branding & properties** → **Publisher verification**: needs a Microsoft Partner Network account on a work/school tenant; free.
5. Send the client ID and secret to the agent as `MS_MAIL_CLIENT_ID` and `MS_MAIL_CLIENT_SECRET` once the backend exists.
