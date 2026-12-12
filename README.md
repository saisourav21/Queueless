# Queueless — Family Digital Health & Zero-Queue Hospital Care

A mobile-first digital health web application paired with a zero-dependency Node.js authentication and session server. Queueless streamlines hospital check-ins with tokenized QR passes, centralizes family health records and consent controls, evaluates government health scheme eligibility, and connects directly to the **MediClaim** health insurance claims portal with secure session autofill.

---

## Project Structure

```text
.
├── server.js        # Zero-dependency Node.js HTTP server, auth API, session store & static host
├── index.html       # App shell, auth gate markup, bottom navigation & modal containers
├── app.js           # Client state, views (Home, Book, Vault, Schemes, Settings) & auth flow
├── data.js          # Bilingual EN/हिन्दी dictionary, family profiles, hospitals, vault & schemes data
├── styles.css       # Design system, theme tokens, accessibility modes & motion rules
├── logo-mark.png    # Transparent header & favicon icon mark
├── logo.png         # Full Queueless brand logo
├── package.json     # Node entry script (`npm start`)
├── .env             # Local server configuration (not exposed over HTTP)
└── data/
    ├── users.json   # Registered/phone-verified user accounts (hashed MPINs + DOB)
    └── sessions.json# Active 24-hour signed session records
```

> The **Insurance** tab opens the built **MediClaim** frontend from `health-claims/dist/client` on the same origin (`http://localhost:8000/health-claims/`).

---

## Quick Start

### 1. Configure `.env`

Create or update `.env` in the project root:

```env
PORT=8000
PHONE_EMAIL_CLIENT_ID=<your-phone-email-client-id>
ALLOWED_PHONE_HOSTS=user.phone.email
SESSION_SECRET=<64-char-hex-secret>
```

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `8000` | Port the HTTP server listens on |
| `PHONE_EMAIL_CLIENT_ID` | `""` | Client ID from `admin.phone.email` for Phone.email OTP verification |
| `ALLOWED_PHONE_HOSTS` | `user.phone.email` | Comma-separated trusted HTTPS hostnames allowed for `user_json_url` |
| `SESSION_SECRET` | Random 32-byte hex per start | HMAC-SHA256 secret used to sign the `queueless_sid` session cookie |

> Setting a fixed `SESSION_SECRET` in `.env` keeps existing login cookies valid across server restarts.

### 2. Run the Server

```bash
npm start
# or
node server.js
```

Open **http://localhost:8000/** in your browser.

> Outbound HTTPS network access is required for `server.js` to fetch and verify `https://user.phone.email/...` payloads during Phone.email OTP sign-in, registration, and MPIN resets.

### Deploy to Vercel

This repository includes `vercel.json` for the Queueless web app, API, and bundled MediClaim frontend. Apply [`supabase/migrations/20261213040000_queueless_auth.sql`](./supabase/migrations/20261213040000_queueless_auth.sql) in the Supabase SQL Editor, then add the values from `.env.vercel.example` in Vercel Project Settings → Environment Variables. `PHONE_EMAIL_CLIENT_ID`, `SESSION_SECRET`, `NEXT_PUBLIC_SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` are required; the anon key and Gemini key enable their respective features. Never commit real keys. Authentication records and sessions use the private Supabase tables on Vercel; local development continues to use JSON files when Supabase is not configured.

---

## Features

### One-Time Login & Authentication Gate (`#auth-gate`)
- **24-Hour Persistent Session**: Signing in once issues an `HttpOnly` signed cookie (`queueless_sid`) valid for 24 hours, unlocking the app automatically across reloads.
- **Mobile + MPIN Login**: Sign in with a 10-digit mobile number and 4–6 digit numeric MPIN (with password visibility toggle).
- **Phone.email OTP Login**: Opens a morphing pill button (`Sign in With Phone` → spinner → purple `Successful` state) backed by Phone.email's `sign_in_button_v1.js` and `window.phoneEmailListener`.
- **Registration with OTP Verification**: Collects First Name, Last Name, Date of Birth (`YYYY-MM-DD`), 10-digit Mobile Number, and 4–6 digit MPIN, then verifies phone ownership via Phone.email OTP before creating the account.
- **Forgot MPIN**: Resets a registered user's MPIN after verifying phone ownership via Phone.email OTP.

### Main App Views
- **Home**:
  - Bilingual greeting (`Namaste, <Full Name>` / `नमस्ते, <Full Name>`) synced to the signed-in user's profile and computed age.
  - Theme-adaptive Upcoming Hospital Visit card with `Show Check-In QR` (15:00 live countdown pass) and `+ Book Another`.
  - Dynamic **UDID Expiry** and **Matched Scheme** alerts for the active family profile.
  - 2×2 Quick Actions grid (**Book Hospital Visit**, **Reception Check-In QR**, **Encrypted Health Vault**, **Matched Govt Schemes**).
- **Insurance (`/health-claims/`)**:
  - Clicking **Insurance** in the bottom navigation opens the **MediClaim** claims portal on the same origin with a floating `← Back to Queueless` button.
  - Automatically prefills **Name of policy holder**, **Date of birth**, and **Registered mobile number** in memory from `GET /api/auth/autofill` using the active `queueless_sid` session cookie.
- **Vault**:
  - Browse records by category (`All`, `UDID / Disability`, `Prescriptions`, `Reports`, `Insurance`), expand structured metadata, enforce adult self-consent locks, and add new records.
- **Schemes**:
  - Automatically evaluates eligibility for **Ayushman Vay Vandana (70+)**, **UDID Disability Pension & ADIP**, **RBSK & U-WIN**, and **Ayushman Bharat PM-JAY**, plus a **Phase 2: Insurer Claim Verification** preview.
- **Settings**:
  - **One-Time Login Session**: Displays the signed-in user, verification status, inline **Set MPIN** form (if not yet set), and **Logout**.
  - **Text Size**: `A-`, `Reset`, `A+` step buttons, `88%–125%` slider, percentage badge, and live preview.
  - **Look & Feel**: **Reduce Motion** (disables all animations, transitions, hover/swipe transforms, and tab fade delays), **High Contrast**, **Compact Layout**, **Full-Width View**, and **Accent Theme** (`Calm Slate`, `Ocean Blue`), persisted in `localStorage`.
  - **Family Health Account & Consent**: Switch between family members, add new linked members, and manage per-member privacy/consent toggles.
- **Header Controls**:
  - Custom Queueless logo mark and `Space Grotesk` wordmark.
  - Instant `EN | हिन्दी` bilingual language toggle.
  - Minimizable/expandable profile pill (`#active-profile-btn`) with a smooth slide-down family profile switcher (`#profile-drawer`).

---

## Security & Privacy Model

- **MPIN Storage**: MPINs are salted with 16 random bytes (`crypto.randomBytes(16)`) and hashed using `crypto.scryptSync(mpin, salt, 32)`. Verification uses `crypto.timingSafeEqual`.
- **Signed Session Cookies**: Session IDs (`24` random bytes) are stored server-side in `data/sessions.json` and signed with HMAC-SHA256 (`sid.signature`) in an `HttpOnly; Path=/; SameSite=Lax; Max-Age=86400` cookie.
- **SSRF & Payload Protection**: Phone.email `user_json_url` verification enforces `https:`, checks hostnames against `ALLOWED_PHONE_HOSTS`, applies an `8000ms` request timeout, and caps responses and JSON request bodies at `64 KB`.
- **Scoped Insurance Autofill (`/api/auth/autofill`)**:
  - Requires a valid `queueless_sid` cookie (returns `authenticated: false` otherwise).
  - Rejects `Sec-Fetch-Site: cross-site` requests (`403`) and sets no `Access-Control-Allow-Origin` header.
  - Returns `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, `Vary: Cookie`, and `X-Content-Type-Options: nosniff`.
  - Exposes only `{ name, dateOfBirth, mobile }`—never `id`, `mpinHash`, or session data—and MediClaim keeps prefilled values in React state only (never written to `localStorage` or URL parameters).
- **Static File Isolation**: Requests to dotfiles (e.g., `.env`), `data/`, `server.js`, `package.json`, `package-lock.json`, or traversal paths return `403 Forbidden`.

---

## API Reference

| Method & Path | Auth | Description |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Health check (`{ ok: true, service: "Queueless", version: "1.0.0" }`) |
| `GET /api/config` | Public | Returns `appName`, `phoneEmailClientId`, and `phoneEmailConfigured` |
| `POST /api/setup/phone-email` | Loopback only | Saves `PHONE_EMAIL_CLIENT_ID` to `.env` from localhost |
| `GET /api/auth/session` | Cookie (optional) | Returns `{ authenticated, user }` with sanitized user fields |
| `GET /api/auth/autofill` | Cookie (same-origin) | Returns `{ authenticated, autofill: { name, dateOfBirth, mobile } }` |
| `POST /api/auth/verify-phone` | Public | Verifies Phone.email `user_json_url`, upserts user, and sets `queueless_sid` |
| `POST /api/auth/login-mpin` | Public | Authenticates 10-digit `phoneNumber` + `mpin` and sets `queueless_sid` |
| `POST /api/auth/register` | Public | Registers user (`firstName`, `lastName`, `dob`, `phoneNumber`, `mpin`, optional `user_json_url`) |
| `POST /api/auth/set-mpin` | Cookie required | Sets or updates the authenticated user's 4–6 digit MPIN |
| `POST /api/auth/reset-mpin` | Public | Resets MPIN using Phone.email `user_json_url` + `newMpin` |
| `POST /api/auth/logout` | Cookie | Removes active session from `data/sessions.json` and clears `queueless_sid` |
| `POST /api/claims` | Public | Demo MediClaim dispatch receipt endpoint (`202` JSON with reference ID) |

---

## Demo Scope & Notes

- User accounts and active sessions persist locally in JSON files (`data/users.json` and `data/sessions.json`); no external database is required.
- Family profiles, hospital slots, vault documents, scheme rules, and `POST /api/claims` responses are demonstration data and do not contact live hospital, ABDM, or insurer systems.

## Fictional document and Gemini research demo

The Home page's **Preview samples** button opens a consent panel inside Queueless. It creates only fictional document fields. The signed-in Queueless session is reused, so there is no second login. This does not connect to a real DigiLocker account or retrieve real documents.

After previewing samples, a separate checkbox permits sending those fictional fields to Gemini for government-scheme research. The main `server.js` loads `GEMINI_API_KEY` and optional `GEMINI_MODEL` from this project's `.env` at startup. The key stays server-side. Restart `npm start` after changing `.env`. Google Search grounding is attempted with `gemini-3.5-flash` by default. When Google Search quota is unavailable, the flow uses a limited saved PM-JAY reference. Results are guidance for further verification, not eligibility decisions.
