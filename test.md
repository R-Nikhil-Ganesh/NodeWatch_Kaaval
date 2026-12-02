# Kaaval — Testing Guide

Covers the mobile app (`frontend_mobile`), the backend it talks to (`backend`), and cross-system checks.
Status legend used in the tables: **A** = automated (a command you run), **M** = manual.

> Maintenance rule: after every major change, add/extend an automated suite and the matching manual rows here.

---

## 0. Setup

| Need | How |
|---|---|
| Backend + DB + MinIO | `start-all.bat` (or `docker-compose up`, then `cd backend && npm start`). Confirm: `curl localhost:4000/health` → `database: connected` |
| Test users | `police1` / `password123`, `forensic1` / `password123` (seeded; see `backend/scripts/seed.cjs`) |
| Mobile → backend URL | `frontend_mobile/.env`: `EXPO_PUBLIC_API_BASE_URL=http://<your-LAN-IP>:4000` (a phone cannot use `localhost`; Android emulator uses `10.0.2.2`) |
| Run the app | `cd frontend_mobile && npx expo start` (use a **dev build** to test permission prompts; Expo Go skips the custom permission text) |
| Demo OTP | `1234` (hardcoded mock — not real MFA) |

---

## 1. Automated checks (run these after every change)

| # | Command (from repo root) | What it proves | Needs backend? |
|---|---|---|---|
| A1 | `cd frontend_mobile && npx tsc --noEmit` | Mobile type-checks | No |
| A2 | `cd frontend_mobile && npx expo lint` | Lint. **Known pre-existing:** 4 `react/no-unescaped-entities` errors at `EvidenceScreen.tsx:413` + warnings | No |
| A3 | `cd frontend_mobile && npx expo export --platform android --output-dir %TEMP%\kx` | Metro bundles the whole app (catches missing modules, e.g. after deleting files) | No |
| A4 | `cd frontend_mobile && npx expo-doctor` | Config/dependency sanity. **Known pre-existing:** Expo patch-version mismatches | No |
| A5 | `cd backend && npm run test:mobile` | **Mobile upload suite** (`backend/tests/mobile_upload.test.js`, 12 tests): hashing, idempotent retry, concurrent-upload race, cross-case id clash, extension/MIME, status codes, case dedupe, sync push, list shape | Yes |
| A6 | `cd backend && npm test` | Legacy end-to-end suite (`test_e2e.js`): health, auth, case, upload, forensics, Section 63, sync, Fabric transfer | Yes (+ Fabric for some steps) |
| A7 | `cd backend && npm run test:ai` | **AI pipeline unit suite** (`backend/tests/ai/ai_pipeline.test.js`, 26 tests): chunking, rank fusion, entity sanitising, grounded-answer prompt + citation parsing, Ollama client (mocked fetch: errors, dimension check, thinking off, OCR payload), OCR routing | No |
| A8 | `cd backend && API_BASE=http://127.0.0.1:4000 npm run test:ai:api` | **AI API suite** (`backend/tests/ai/ai_api.test.js`, 11 tests): auth, ask validation/scoping (404 for non-court cases), no 500 when Ollama/pgvector are missing, search still finds filed text, Registrar-only entity confirmation, audit trail. Passes with or without Ollama. Run after `npm run db:migrate` and a backend restart | Yes |
| A9 | `cd frontend_web && npx tsc --noEmit -p .` | Web portal (incl. `legal/`) type-checks | No |
| A10 | `cd backend && AI_FULL=1 API_BASE=http://127.0.0.1:4000 npm run test:ai:full` | **AI full-stack suite** (`backend/tests/ai/ai_semantic.test.js`, 4 tests) with REAL Ollama + pgvector: meaning-based search ("knife" finds "blade"), cited Q&A, refusal of facts from other cases, no cross-case citations. Skipped without `AI_FULL=1`; takes ~1 min the first time (model load) | Yes + Ollama + pgvector |
| A11 | `cd backend && npm run test:evidence:unit` | **Classification logic** (`backend/tests/evidence/classification.test.js`, 8 tests): PRIMARY needs source hash AND lifting video, the "why secondary" explanations, video file-type check | No |
| A12 | `cd backend && API_BASE=http://127.0.0.1:4000 npm run test:evidence` | **Lifting-video API suite** (`backend/tests/evidence/lifting_video.test.js`, 9 tests): Forensics-only (401 without login, 403 for Police/Legal), rejects missing/non-video files and unknown evidence, SECONDARY -> PRIMARY with hash recorded and audit entry, no replacement (409), simultaneous attach race (exactly one wins), compromised evidence refused, explanation present on web and legal evidence lists. Cleans up its own test cases | Yes |
| A13 | `cd backend && npm run test:network` | **LAN address detection** (`backend/tests/network/lan_address.test.js`, 9 tests): picks Wi-Fi over WSL/Docker adapters, follows a network change, ignores link-local/public/IPv6, offline gives null, explicit override wins | No |
| A14 | `cd backend && npm run test:documents:unit` | **Document size/format helpers + NUL cleanup** (`backend/tests/documents/document_meta.test.js`, 6 tests): tiny files are 1 KB not 0, format from extension, which records need their size read from storage, NUL/control characters never reach the database | No |
| A15 | `cd backend && API_BASE=http://127.0.0.1:4000 npm run test:documents` | **Case Files size suite** (`backend/tests/documents/file_size.test.js`, 6 tests): 300-byte upload = 1 KB, rounds up, a record filed without a size is filled from the stored file and saved, missing/no file stays unknown without an error, a file containing NUL bytes uploads (was a 500). Cleans up after itself | Yes |

Test runs clean up the cases they create (`backend/tests/helpers/cleanup.js`), except A5, which leaves `CASE_UT_*` style cases behind.

Expected: A1/A3 clean; A5 all 12 pass. A5 fails every test with "Backend not reachable" if the backend is down — start it first.

---

## 2. Mobile manual tests

Use two devices/emulators or the web portal (`frontend_web`) as the "other side" where noted.

### 2.1 Authentication
| # | Steps | Expected |
|---|---|---|
| M1 | Valid email + password → biometric → OTP `1234` | Lands on Dashboard |
| M2 | Wrong password | "Access Denied / Invalid credentials", stays on login |
| M3 | Wrong OTP | "Invalid OTP" |
| M4 | Device with no biometrics | Info alert, proceeds to OTP |
| M5 | Log in, kill app, relaunch (online) | Session restored straight to Dashboard |
| M6 | Log in, airplane mode, kill app, relaunch | Session restored from cached JWT + local profile |
| M7 | Sign out, relaunch | Login screen (no auto-restore) |
| M8 | Server unreachable on login, no prior session | "No Connection" alert |
| M9 | Seeded `ADMIN` / `FORENSICS` / `POLICE` logins | Dashboard tiles/buttons match role (Create Case only for police/investigator/admin) |

### 2.2 Cases
| # | Steps | Expected |
|---|---|---|
| M10 | Create case (online) | Appears at top; present in web portal / `GET /cases` |
| M11 | Create case with empty title or location | "Please fill in all fields" |
| M12 | Create case in airplane mode | Saved locally, "queued" message; after reconnect it appears on the server **once** |
| M13 | Create case, then create again quickly / retry after timeout | No duplicate; a 409 from server is treated as success |
| M14 | Created case shows officer name, location, timestamp, `pending` hash | Not "Unassigned"/"Recent" after a live sync |

### 2.3 Evidence upload (core)
| # | Steps | Expected |
|---|---|---|
| M15 | Camera capture → name it → upload (online) | "Uploaded and registered"; item shows in case with image; server row has correct `file_hash` |
| M16 | Gallery pick of a **PNG** with a name without extension | Server `file_name` ends `.png`, `mime_type` `image/png` |
| M17 | Cancel at the naming prompt | Nothing uploaded |
| M18 | Deny camera permission | "Camera access is required", no crash |
| M19 | Upload in airplane mode | "Saved locally, queued"; item visible immediately |
| M20 | Reconnect after M19 (or bring app to foreground) | Item uploads automatically; case syncs first, evidence second; **exactly one** server record |
| M21 | Several offline uploads, then reconnect | All sync, in order, no duplicates |
| M22 | Kill app while an upload is queued, relaunch online | Queued upload still completes |
| M23 | Throttle/blackhole the network mid-upload (e.g. wifi with no internet) | Gives up after ~90 s (no infinite spinner), item queued, later syncs |
| M24 | Flip network on/off rapidly during upload | No duplicate records, stored file not lost (verify the file opens from the web portal) |
| M25 | Force a server rejection (stop Postgres, or log in as a user deleted from DB) | User sees the real error; item is **not** claimed as success |
| M26 | Many flaky reconnects (toggle airplane mode 6+ times) with one item queued | Item is **not** marked FAILED (network errors don't burn retries) |
| M27 | Upload to a case whose server row was deleted | Rejected with clear error; retry counter increments, stops at 5 |
| M28 | Tap "upload" twice quickly | One record |
| M29 | Check integrity badge on web dashboard after upload | `UNVERIFIED`, **not** `COMPROMISED` |
| M30 | Download the uploaded file from the web portal and `sha256sum` it | Equals the hash shown in the app |

### 2.4 Offline persistence & sync
| # | Steps | Expected |
|---|---|---|
| M31 | Log in online, open a case with evidence, airplane mode, force-quit, relaunch | Cases **and their evidence entries** still listed (metadata); on-device captures show images |
| M32 | Create case offline, reconnect, trigger refresh while it is still pending | Pending case stays visible (not wiped by the pull) |
| M33 | Delete a synced case in the web portal, relaunch mobile online | It disappears locally; an unsynced local case is untouched |
| M34 | Server returns an empty list (new empty DB) | Local cache is not wiped |
| M35 | Install new build **over** an old one (existing SQLite DB) | App boots; no data loss; `thumbnail_uri` migration runs |
| M36 | Reopen app after dev Fast Refresh / backgrounding for hours | No "NativeDatabase" errors surfaced as "offline" |
| M37 | Evidence of type video/PDF from web portal | Thumbnail shows (online); icon placeholder when no thumbnail |
| M38 | A queued sync item fails once (stop backend during flush) then start backend | Item retries on next trigger (up to 5), not stuck forever |

### 2.5 Reports, permissions, UI
| # | Steps | Expected |
|---|---|---|
| M39 | Generate PDF report for a case with evidence | PDF created and shareable; hashes listed |
| M40 | First launch fresh install | Camera/photos prompts use the Kaaval permission text (dev/EAS build) |
| M41 | Rotate / small screen / dark mode | Screens usable, no clipped buttons |
| M42 | Cold start with no network and no cache | App opens to login, no crash |
| M43 | Background → foreground | Sync listener fires (check backend log for `/api/sync/push`) |

---

## 3. Backend / API tests (curl or Postman)

| # | Request | Expected |
|---|---|---|
| B1 | `POST /api/auth/login {email,password}` | `{user, token}`; 401 `{message}` on bad creds |
| B2 | `GET /cases` | Array; each case has `evidence[]` with `uri`, `hash`, `file_hash`, `timestamp` |
| B3 | `POST /cases` twice with same `caseId` | 201 then 409 |
| B4 | `POST /cases` with unknown `userId` | 401 "Unrecognized user session" |
| B5 | `POST /cases/:id/evidence` (multipart) | 201; repeat with same `evidenceId` → 200 + `duplicate:true` |
| B6 | Same, `type=image/jpeg` | 400 (must be IMAGE/VIDEO/…) |
| B7 | Same, unknown case / no file | 404 / 400 |
| B8 | Same `evidenceId`, different case | 409 |
| B9 | `POST /api/sync/push` CASE CREATE twice | Both `ok`; one row; `created_by_user_id` set |
| B10 | `POST /cases/:id/evidence/:eid/verify` | `matched`, `integrityStatus` |
| B11 | `GET /evidence/:id`, `/evidence/history/:id`, `/case/:id` | Ledger data, or DB fallback when Fabric is down |
| B12 | `POST /transfer/request` then `/transfer/accept` | Status flows `IN_TRANSFER` → `IN_CUSTODY`; outbox rows enqueued |
| B13 | Check `blockchain_outbox` after upload | One `CREATE_EVIDENCE` row (not two) for a retried upload |
| B14 | Concurrency: fire 5 identical uploads in parallel | 1 DB row, object in MinIO intact |

---

## 4. Other tests worth running

**Data integrity & chain of custody**
- Tamper test: change a byte in the MinIO object, run verify → expect `COMPROMISED`.
- Hash agreement across layers: device-computed hash == server `file_hash` == `sha256sum` of the downloaded file.
- Audit trail: every upload/transfer/verify produces an `audit_logs` row with `source = MOBILE`.

**Security** (known gaps: mobile endpoints are currently unauthenticated and the OTP is a demo)
- Call `/cases`, `/api/sync/push` with no token → currently succeeds (documented gap; should become 401 once auth is enforced).
- Forge a `userId` in the upload form → server uses that user's role/org; verify behaviour is acceptable.
- Oversize upload (>100 MB) → clean error. Wrong MIME/extension mismatch.
- SQLi probes in case title / names (parameterised queries — expect stored as text).

**Resilience**
- Kill Postgres mid-upload: object cleaned from MinIO, client gets an error, retry succeeds later.
- Kill MinIO: upload fails with an error (not a silent success).
- Expired JWT offline: restore path clears token and shows login.

**Performance**
- Upload a 20–50 MB file: hashing on-device doesn't freeze the UI or OOM (hash reads the whole file as base64 — watch memory on low-end phones).
- 200 cases × 20 evidence items: Dashboard and boot load time (boot now loads all evidence in one query).

**Cross-system**
- Web portal: evidence uploaded from mobile appears, hash/integrity match, Section 63 flow works.
- Fabric: outbox worker anchors `CREATE_EVIDENCE`; `/health/fabric` ok; `on_chain_status` moves off `BLOCKCHAIN_PENDING`.

---

## 5. Known gaps (don't report as new bugs)
- Mobile/sync endpoints have **no auth** (deliberately deferred).
- OTP `1234` is a mock.
- Pulled evidence **images** don't render offline (presigned URLs expire); on-device captures do.
- No mobile unit-test runner (jest) is set up; mobile logic is covered by A1–A3 + manual tests + the backend suite. Adding jest-expo would let the mapper/sync functions be unit-tested.
- `expo lint` errors at `EvidenceScreen.tsx:413`; Expo patch-version mismatches.

## 6. Test log template
```
Date: ____  Build/commit: ____  Device/OS: ____  Backend: local/staging
A1 ☐  A3 ☐  A5 ☐ (12/12)  A6 ☐
Manual IDs failed: ____   Notes: ____
```

## Expo SDK 58 upgrade checks

The mobile app targets **Expo SDK 58** (RN 0.88, React 19.3) so it opens in Expo Go SDK 58. Use Node 22.13+/24 LTS (Node 25 triggers engine warnings).

- [ ] `cd frontend_mobile && npx expo-doctor` -> 20/20 checks pass
- [ ] `npx expo export --platform android` bundles without errors
- [ ] `npx expo start -c`, scan QR in Expo Go SDK 58 -> app opens, no "incompatible SDK" error
- [ ] Smoke: login, capture evidence (camera/picker), offline SQLite save + sync, presigned MinIO upload, PDF export/share, biometric prompt
- [ ] Phone can reach the backend/MinIO LAN IP set in `frontend_mobile/.env`

### Field encryption (`frontend_mobile/src/db/encryption.ts`)

AES-256-GCM via `expo-crypto`; stored values look like `enc2:<base64>`. Legacy plaintext rows are still read correctly.

- [ ] Capture new evidence, then inspect the SQLite file (or log a raw row): `file_hash`, `metadata_hash`, `collected_location`, `name` start with `enc2:`
- [ ] The evidence list/detail screens still show the decrypted values
- [ ] Rows saved before this change (plaintext) still display unchanged
- [ ] Restart the app: values still decrypt (key persisted in SecureStore)
- [ ] Release build: if encryption fails the save errors out (no plaintext fallback outside `__DEV__`)

### Offline login after logout

On every successful online login the app stores a salted hash of the password in SecureStore (`src/utils/offlineCredentials.ts`).

- [ ] Log in online once (this stores the credential), then log out
- [ ] Airplane mode on, log in with the same email/password -> "Offline Mode" prompt, then biometrics + OTP, then Dashboard
- [ ] Airplane mode on, wrong password -> "Access Denied" (not the "no offline session" message)
- [ ] Airplane mode on, an email never used online on this device -> message asking to log in online once
- [ ] Back online, log out and in again -> online login works and refreshes the stored credential

### Offline evidence backlog sync

- [ ] Airplane mode on, capture 3+ evidence photos on one case, then turn it off
- [ ] All of them reach the PC (evidence list on the web dashboard) within ~2 minutes, without reopening the app
- [ ] A failed attempt right after reconnect retries automatically (Metro log: repeated `[sync] evidence upload retry failed` then a successful `uploadCaseEvidence <- response`)

### Evidence files in permanent storage

- [ ] After capturing evidence, the local file path contains `/files/evidence_files/` (documentDirectory), not `/cache/`
- [ ] Clear the app's cache (Android settings > Apps > Expo Go > Storage > Clear cache), then upload a previously queued offline photo -> still uploads

### Login keyboard handling

- [ ] Tap the email field -> the form scrolls/lifts so the field and the field below it are visible above the keyboard
- [ ] Tap the password field and type -> typed text stays visible; Login button reachable
- [ ] Phase 3 (OTP) field is also visible above the keyboard
- [ ] Closing the keyboard returns the form to its centered layout

## Local AI document intelligence (Ollama + pgvector)

Setup: `npm run db:migrate`, restart the backend, Ollama running with `gemma4:e4b` and `nomic-embed-text` pulled. Semantic search additionally needs the pgvector Postgres image (`docker compose up -d postgres` after the image change; see the REINDEX note in `docker-compose.yml`).

### Indexing and OCR
- [ ] As Registrar (`legal5`), upload a text-based PDF to a court case -> within ~1 minute the document drawer shows "Details found in this document" (AI suggestion — unverified)
- [ ] Upload a **scanned** PDF / a photo of a printed FIR (JPG/PNG) -> drawer shows "Read from scan"; searching for a phrase from the scan finds the document
- [ ] Stop Ollama, upload a document -> upload still succeeds immediately; start Ollama -> it is indexed shortly after (stays PENDING meanwhile, does not become FAILED)

### Search and Q&A
- [ ] (pgvector) Search by meaning with no shared words (e.g. "knife recovered" for a document saying "blade found at the scene") -> document appears
- [ ] Stop Ollama -> legal search still returns normal full-text results, no error
- [ ] "Ask about this case" appears on Case Files only when AI is available; answer cites sources `[1]`; clicking a source opens that document
- [ ] Ask something not in the documents -> "The filed documents do not contain this information."
- [ ] Ask on case A never cites documents from case B

### Human-in-the-loop and audit
- [ ] As a non-Registrar the suggestions are read-only (no Confirm button, chips not clickable)
- [ ] As Registrar, exclude a wrong chip, click Confirm -> badge becomes "Confirmed by Registrar"; reload keeps it
- [ ] Audit log shows `AI_INDEX_DOC`, `AI_ASK`, `AI_CONFIRM` entries with model name
- [ ] Evidence hashes / integrity status are unchanged by any AI action

## Lifting video & "why is this secondary"

Setup: restart the backend. Log in to the police/forensics portal. Use evidence that is SECONDARY with no lifting video (all demo evidence is).

- [ ] Evidence Vault card for SECONDARY evidence shows a line such as "Secondary: no lifting video on record" (hover shows the full explanation)
- [ ] "View Class" -> the paragraph at the top explains why it is secondary (no lifting video; primary needs both a source hash and a lifting video; needs a Section 63 certificate to be approved)
- [ ] As a **Police** or **Admin** user: no "Attach lifting video" section appears
- [ ] As **Forensics** (`forensic1`): "Attach lifting video" appears; the button is disabled until a file is chosen
- [ ] Choose a non-video file (e.g. .txt) -> rejected with a clear message and the evidence stays SECONDARY
- [ ] Choose a real video -> modal shows "Lifting video attached. This evidence is now PRIMARY.", badge turns green, the lifting-video row shows PRESENT with a "Watch video" link and a hash, the attach section disappears
- [ ] Reload: the evidence is still PRIMARY; the card no longer shows the "Secondary:" line; "Approve for legal" works without a Section 63 certificate
- [ ] Audit log has an `ADD_LIFTING_VIDEO` entry by the forensics user (title "Classification SECONDARY -> PRIMARY")
- [ ] Open the same evidence again as Forensics: no way to attach a second video
- [ ] Compromised evidence: no attach option
- [ ] Legal portal -> Evidence -> open an item: a "Why Secondary" / "Why Primary" box explains the classification

## Changing Wi-Fi / IP address

Setup: backend running; phone on the same Wi-Fi as the PC (A13 below covers the detection logic).

- [ ] `npm run test:network` passes (A13)
- [ ] `curl http://localhost:4000/health` -> `phoneAccess.lanIp` equals the PC's current Wi-Fi IP (`ipconfig`) and `minioEndpoint` is `http://<that IP>:9002`
- [ ] Switch the PC to another Wi-Fi/hotspot (no config edits). Within a few seconds `/health` shows the **new** IP
- [ ] Restart Expo with `npx expo start -c`, reload the app on the phone (same new network): login works, cases load
- [ ] Open an evidence photo/video and a thumbnail on the phone: they load (their links use the new IP:9002)
- [ ] Capture and upload evidence on the phone: it reaches the PC
- [ ] `docker compose up -d` after the switch starts MinIO without a "cannot assign requested address" error (it no longer binds to a specific IP)

## start-all.bat

- [ ] With Docker Desktop stopped: prints "Docker is not running" and exits (nothing else is started)
- [ ] With Docker Desktop running: starts Postgres + MinIO, waits for Postgres healthy
- [ ] Starts Ollama if it is not already running, pulls `gemma4:e4b` / `nomic-embed-text` only if missing, and warms the model
- [ ] Runs `npm run db:migrate`, opens separate windows for Backend (4000), Web (5173) and Expo, and reports "Backend is up"
- [ ] Running it a second time while everything is up does not break anything (Ollama detected as already running)

## Case file sizes (registrar view)

- [ ] Legal portal -> Case Files: every card shows a real size (e.g. `150 KB`, `230 KB`), none show `0 KB`
- [ ] Upload a very small text file as Registrar: it shows `1 KB`
- [ ] A record whose file is missing from storage shows `—` (not `0 KB`) and the page still loads
- [ ] Copied case (merge/port): the copied FIR and witness statements show the same sizes as the originals
