# Guardian Monitor Threat Model

Trimester 3, 2026. Owner: Guardian Monitor security (Project Lead). Review this at the start of every trimester and whenever a new component or data type is added.

## 1. What we are protecting

Guardian Monitor is a multi-organisation care platform. Clinics, hospitals and care homes each have their own organisation, staff and patients. The main rule is simple: **a user can only see and change data in the organisation they belong to, and only what their role allows.**

| Asset | Why it matters |
|---|---|
| Patient records (medical records, prescriptions, vitals, care plans, logs) | Health information under the Australian Privacy Principles. A leak harms patients and the care organisation. |
| Staff accounts and profiles | Contact details, roles and payroll or banking fields. Account takeover gives access to patient data. |
| Organisation membership and approvals | Decides who can see what. If this is wrong, every other check is wrong too. |
| Login tokens, OTP codes and reset links | Whoever holds them acts as the user. |
| Billing and payment records | Financial data and invoices. |
| Server secrets (database URI, JWT secret, email and storage API keys) | Give full access to all data. |
| Notifications and messages | Can contain patient names and task details. |

## 2. How the system fits together

```
Web dashboard (React)  ─┐
                        ├─ HTTPS + JWT ─>  Express API (Vercel) ─> MongoDB
Android app             ─┘                     │   ├─> Redis / BullMQ (email and task queues)
                                               │   ├─> Brevo (email)
Socket.IO (live notifications, messages) <─────┘   └─> Cloudflare R2 (documents)
```

Roles: admin, doctor, nurse, caretaker, plus patient self-registration. Admins approve new staff into their organisation.

### Trust boundaries

1. **Browser or phone to API.** Everything the client sends is untrusted, including IDs, roles and organisation IDs in the body or query.
2. **API to database.** The API must add the organisation and role filters itself. The database does not enforce them.
3. **API to third parties** (email, storage, queues). Secrets live on the server only.
4. **GitHub and CI.** The repositories are public, so anything committed is public, including history.

## 3. Threats (STRIDE)

| # | Threat | Example in Guardian | Main controls | Status |
|---|---|---|---|---|
| S1 | Spoofing: someone uses another user's identity | Stolen or guessed token, reused OTP, a socket claiming another user's ID | JWT checked with a fixed algorithm, OTP expiry and single use, socket registration checks the login token | Partly done. OTP fix and socket check in review. |
| S2 | Spoofing: self-registration as a privileged role | Signing up as an admin through the public API | Public registration cannot create admins. New staff start as pending. | Done (#139) |
| T1 | Tampering: changing fields the server should control | Sending `role`, `approved` or `orgId` in a request body | Server sets these fields, allow-lists for updates | Done for registration and profiles (#139, #154) |
| T2 | Tampering: changing another organisation's data | Editing or deleting a task or patient in a different organisation | Organisation scoping on every write | Staff done (#145). Tasks and patients in review. |
| R1 | Repudiation: no record of who did what | An approval or payment with no actor recorded | Approver and time stored on approvals, payment records store the admin | Partly done (#144). Security event logging planned. |
| I1 | Information disclosure across organisations | Staff lists, search or patient lists returning other organisations' data | Organisation taken from the logged-in account, never from the client | Staff done (#145). Patients in review. |
| I2 | Information disclosure inside an organisation | Non-admins seeing emails, phone numbers, payroll or banking fields | Role-based field allow-lists | Done (#145) |
| I3 | Account enumeration | Login or password reset revealing whether an email exists | Generic responses | Done (#146) |
| I4 | Secrets in the repository | Connection strings or keys in code, config or workflows | Secrets in environment variables and GitHub Secrets, secret scanning on every PR, rotation of anything ever committed | Scanning being added. Clean-up and rotation ongoing. |
| I5 | Sensitive data in logs | Full API responses or health data in the browser console or app logs | No sensitive values in logs, debug logging off in release builds | Android done (#481). Dashboard console logging logged as a bug. |
| D1 | Denial of service | Password guessing, OTP guessing, large uploads | Rate limiting, account lockout, upload size limits | Partly in place. Review in Sprint 3. |
| E1 | Elevation of privilege | A user approving their own account, a caretaker updating other accounts, a non-admin calling admin routes | Role checks from the database on every request, approval scope checks | Done (#139, #144, #154) |
| E2 | Cross-site attacks from other websites | A malicious site calling the API or opening a socket with the user's browser | CORS allow-list, origin check on socket handshakes, security headers | Done (#141) |

## 4. Priorities for the rest of T3 2026

1. Merge the open organisation scoping work for patients and tasks, and the OTP fix.
2. Secret scanning on every PR. Rotate any credential that has ever been committed, then remove it from the files.
3. Separate token types, so a token made for one purpose (for example an email link) cannot be used for another.
4. Security event logging for logins, approvals, role changes and failed access checks.
5. Retest the issues from last trimester's security review after the fixes merge.

## 5. Known limits

- History in a public repository cannot be made private. Removing a secret from the files does not remove it from history, so rotation is the real fix.
- The Android app and the dashboard trust the API for all access decisions. Hiding a button in the UI is not a security control.
- This model covers the backend, dashboard and Android app. The AI services are out of scope for T3 2026.
