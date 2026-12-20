---
description: Execute only the current approved milestone's scope and stop with a walkthrough artifact.
---

# /next-milestone — Scoped Milestone Execution Workflow

Use this workflow to implement **strictly one milestone at a time** without racing ahead into future milestones.

## Steps

1. **Locate the Approved Implementation Plan & Milestone Tracker**
   - Read the active implementation plan and identify the **single next incomplete milestone** (e.g., M1, M2, M3, …) and its exact **Acceptance Criteria**.
   - Read `.agents/rules/aeolus-rules.md` to confirm all privacy, data-honesty, token, and licensing invariants.
   - If the milestone scope is ambiguous or unapproved, STOP and ask the user before editing any files.

2. **Declare Strict Milestone Scope**
   - List the exact deliverables and Acceptance Criteria for the current milestone.
   - Explicitly list what belongs to **later milestones** and MUST NOT be implemented in this turn.

3. **Implement Only the Current Milestone**
   - Build only the files, packages, endpoints, and tests required by the current milestone's Acceptance Criteria.
   - If a future-milestone dependency is needed as a contract stub (e.g., an M3 provider status entry during M1), mark it explicitly (`pending_m3` / `unavailable`) and NEVER fabricate live data.

4. **Run Milestone Verification**
   - Run `npm run build`, `npm test`, and `npm run check:contrast` (or invoke `/verify` when UI changes are included).
   - Confirm every single Acceptance Criterion for the current milestone is satisfied with concrete evidence.

5. **Stop and Write Walkthrough Artifact**
   - Create/update a concise `walkthrough.md` artifact summarizing:
     - Milestone completed and deliverables created/updated
     - Verification command outputs and pass/fail status
     - Explicit confirmation that work stopped at the milestone boundary
   - **STOP HERE.** Do NOT begin the next milestone until the user explicitly requests `/next-milestone` again.
