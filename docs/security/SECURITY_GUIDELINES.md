# Guardian Monitor Security Guidelines

Short rules for everyone who writes code for Guardian Monitor (backend, dashboard and Android). They come from the [threat model](THREAT_MODEL.md). If a rule gets in the way, ask in the team chat before working around it.

## Access control

- Get the user, role and organisation from the verified login token and the database. Never trust an ID, role or organisation sent by the client.
- Every route that reads or changes organisation data must filter by the user's organisation. A missing filter is a data leak, not a bug for later.
- Check the role on the server for every protected route. Hiding a page or button in the dashboard or app is not enough.
- Pending users and pending join requests do not count as organisation members.
- Users can only change their own profile, unless they are an admin acting inside their own organisation.

## Data handling

- Return only the fields the caller needs. Use an allow-list of fields, not a block-list.
- Contact details, payroll and banking fields are for admins only.
- Do not log tokens, passwords, OTP codes, full API responses or health data. This applies to the browser console and Android logs too.
- Use fake data in tests, screenshots and bug reports. Never use real patient or staff details.
- Handle patient data in line with the Australian Privacy Principles: collect only what is needed and keep it inside the organisation.

## Secrets

- Secrets go in `.env` locally (never committed) and in GitHub Secrets or Vercel settings for CI and deployment.
- Never paste secrets, tokens or passwords in Teams, Planner, PR descriptions or screenshots.
- Secret scanning runs on every pull request. If it finds a real secret, do not just delete it in a new commit. Tell the Project Lead, because the value has to be changed.

## Authentication

- Use the existing `verifyToken` and role middleware. Don't write a new token check in a route.
- Verify JWTs with an explicit algorithm (`HS256`).
- Login, OTP and password reset responses must not reveal whether an account exists.
- Socket.IO clients register with their login token, not a user ID.

## Pull requests

- Changes to login, roles, organisations, patient data, billing or secrets need a review from the Project Lead or a backend lead before merge.
- Add tests for the security rule you change. Test the "should be refused" case as well as the happy path, including other organisations and other roles.
- Use a general PR title for security fixes. Don't describe how to exploit an unfixed issue in public. Talk to the Project Lead privately first.
- Keep PRs small and focused, so the security-relevant part is easy to review.

## Reporting a security issue

Message the Project Lead privately on Teams with what you found and how to reproduce it. Don't post it in group chats, Planner or GitHub until it is fixed.
