# Family Manager review, December 2026

The review covered the backend, database migrations, shared API, React web app, native app, delivery workers, tests and build tooling. The architecture report scanned the repository, and a query review covered loops in the Python application. Detailed review and performance measurements focused on billing, module permissions, Discovery Lab, Homeschool, chores and recipes. The checks used synthetic households and local builds.

## Connected workflows

- A child selects **Finish exploration** on the web or in the native app. A parent with Discovery Lab management access can select an active child. This is an explicit completion report. Opening the lesson, changing a slider or starting a package does not count.
- The server checks the child's access to the lesson, including the approved version for uploaded packages. It uses the household time zone and accepts one completion per child, exploration and day. Repeated submissions reuse the original result.
- With Homeschool enabled, the server looks for a single active subject with the same name, ignoring surrounding whitespace and case. It adds a present entry with an exploration note only when there is no attendance record for that child, subject and date. Existing entries, absences and teacher comments win.
- Missing or ambiguous subjects appear on the web parent Today page and in Homeschool. A parent who can manage both modules can create the proposed subject, select an existing active subject or dismiss the suggestion. Review uses the original date. Selecting a differently named subject applies to that completion only. A disabled Homeschool module leaves the completion in Discovery Lab.
- An approved chore links to that child's ledger through Money. The link selects only from authorized balances. A child sees Today and My Money first in compact web navigation.
- Family Plus billing is separate from allowance transactions. See the [Stripe configuration and rate policy](household-payments.md).

## Measurements and changes

| Area | Result |
| --- | --- |
| Owner directory | Two SQL statements per page, including count and masked owner details. Previously a full 25-row page could take 102 statements. Search waits 250 ms after typing, filters by payment permission and subscription state, and ignores stale responses. |
| Household permissions | The fixture previously used 63 statements to construct the account list. The new query-count test caps it at six. View and manage grants are computed together. |
| Support directory | One joined lookup. Searching no longer creates billing records. |
| Cookbook | Five summary queries per batch of up to 500 recipes, plus the list query. Ingredient counts and feedback averages are aggregated in SQL. |
| Discovery permissions | Bulk access edits load existing bundled and package overrides together instead of looking up each selected lesson. |
| Initial web JavaScript | Main Vite chunk fell from 611.82 kB to 409.93 kB. Operations and Family Tree load when opened. |
| Discovery catalog | The route chunk fell from about 1,178 kB to 31.98 kB. Simulations, uploaded package code and the authoring panel load on demand. |

Bundle figures are minified file sizes from local builds. They exclude styles, images, cached resources and network latency. These changes do not reduce the cost of rendering a full 3D scene once opened.

## Next performance targets

1. Both parent Today screens still request eligible chores per child. Measure end-to-end latency on larger households before adding a household summary endpoint. Preserve the existing per-child failure isolation and date and rotation semantics.
2. Three.js still produces a 588 kB chunk when needed. Profile time to first usable experiment on an entry-level phone. Keep the offline native scene checks and visual interaction coverage when reducing scene dependencies.
3. Household search uses literal substring matching on adult email and name. For a large deployment, examine SQLite query plans with representative anonymized data before adopting a search index. Keep child email excluded.
4. Family Tree cleanup and notification workers perform repeated file and delivery checks. Measure backlog and claim latency before batching these reads. Their current per-item checks protect against deleting referenced assets and delivering stale notifications.

## Verification scope

The full backend run initially exposed a fixed historical schema-count assumption. The upgrade tests now allow the three additional registered tables while continuing to verify unchanged existing rows, foreign keys and Alembic parity. All failed cases passed in the migration rerun. The affected backend suites were also run after the final changes.

Browser smoke coverage includes all 26 bundled lessons on desktop and phone layouts, the signed-in child and parent attendance flow, auth and role boundaries, settings and the operator UI. Dashboard browser data is synthetic. Billing API tests use the Stripe SDK signature verifier and a simulated Stripe transport. A real Stripe sandbox and a live payment have not been exercised.
