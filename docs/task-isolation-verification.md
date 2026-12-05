# Sprint 1 – B3: Verify Task Isolation

## Project Details

- Project: Guardian Monitor
- Team: Backend
- Contributor: Keshara Dissanayake
- Task: Organisation-Scoped Task Access
- Subtask: B3 – Verify Task Isolation

## 1. Objective

Verify that users can only access and modify tasks
belonging to their authorised organisations.

## 2. Test Environment

- Docker Desktop
- Node.js
- Mocha
- Chai
- MongoDB Memory Server

## 3. Test Setup

Two independent organisations were created directly
using automated test fixtures.

Each organisation contains its own administrators,
doctors, nurses, caretakers, patients and tasks.

The tests operate independently of Task A and do not
use the application's development database.

## 4. Test Scenarios

| Test Scenario | Expected Result | Status |
|---|---|---|
| View own organisation tasks | Access allowed | Pass |
| View foreign organisation tasks | Access restricted | Pass |
| Filter by foreign patient | Access restricted | Pass |
| Filter by foreign assignee | Access restricted | Pass |
| Create authorised task | Task created | Pass |
| Update authorised task | Task updated | Pass |
| Delete authorised task | Task deleted | Pass |
| Assign task to foreign staff | Request rejected | Pass |
| Update foreign task | Request rejected | Pass |
| Delete foreign task | Request rejected | Pass |
| Verify rejected writes | Records unchanged | Pass |

## 5. Test Execution

The following integration test suites were executed
independently inside a Docker test environment.

```bash
node node_modules/mocha/bin/mocha.js --no-config --no-package src/test/taskOrganizationReadFlow.cjs --exit
node node_modules/mocha/bin/mocha.js --no-config --no-package src/test/taskOrganizationWriteFlow.cjs --exit
```

## 6. Test Results

| Test Suite | Passed | Failed |
|---|---:|---:|
| B1 Organisation-Scoped Reads | 16 | 0 |
| B2 Organisation-Scoped Writes | 18 | 0 |
| Existing Regression Tests | 12 | 0 |
| Total | 46 | 0 |

## 7. Pull Request Evidence

- [B1 Pull Request #149](https://github.com/Gopher-Industries/guardian-backend/pull/149)
- [B2 Pull Request #150](https://github.com/Gopher-Industries/guardian-backend/pull/150)

## 8. Conclusion

All 34 organisation-isolation tests and 12 selected
regression tests passed successfully.

The results demonstrate that authorised task operations
are permitted, cross-organisation operations are rejected,
and rejected writes leave existing database records unchanged.