---
name: AfuChat-only accounts
description: Engagera never creates accounts; sign-in checks whether the email is registered and sends new users to afuchat.com/register.
---

Accounts are created on the AfuChat platform only. The web and mobile apps have no sign-up flow: `/sign-up` redirects to `/sign-in`, and the Worker's `POST /v1/auth/signup` route is gone (it answers 404).

**Why:** product decision — one identity per person across AfuChat, and no account creation through Engagera.

**How to apply:** before signing in, the client calls `POST /v1/ai/auth/account-exists` with `{ email }` → `{ exists: boolean }`. The Worker resolves it through the Auth Admin API (`/auth/v1/admin/users`, paged by 1000) because `auth.users` is not exposed through PostgREST. `exists: false` shows the "register on AfuChat" prompt; a failed check (503) falls back to a normal sign-in attempt, so an outage never blocks a real user. Never add a signup route back — point new users at https://afuchat.com/register.
