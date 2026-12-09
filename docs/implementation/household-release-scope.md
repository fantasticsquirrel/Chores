# Household release scope

Record the candidate commit, web asset or signed binary digest, test environment, date, and result for each gate. **Source** means code exists, **enabled** means policy permits it for the intended household, **deployed** means the running version was checked, and **device-tested** means a named physical device ran the actual signed candidate. None implies the next.

| Area | Source and policy | Before claiming release |
| --- | --- | --- |
| Core household day | Parent and child chores, submissions, decisions, homeschool and cookbook are module-scoped. Mobile already has a bottom bar and More. | Verify parent → child → parent, a view-only account, a disabled module, narrow width, large text, keyboard, interrupted connection, and return from background. Test TalkBack on hardware. |
| Notifications | Both clients have an inbox. The settings API currently supports chore reminders, quiet hours and approval alerts. Homeschool and admin notification preferences are **not** shipped. | Add other module events and scoped preferences in the inbox rather than adding navigation tabs. A successful in-app read is not proof of device push delivery. |
| Allowance | The parent chore page is intentionally money-free. Legacy finance APIs and reward history exist. This is separate from billing for Family Manager itself. | Product decision: household opt-in or compatible retirement. Preserve existing rewards, ledger history and exports. Do not hide a historical balance by setting it to zero. |
| Family Tree | Source includes private storage, transfers, family permissions and opt-in gates. | Keep broad activation gated on the [operator runbook](../operations/family-tree.md), a verified recovery package, and device acceptance. |
| Subscription billing | Provider-neutral account records and restricted support operations exist. | No claim of live checkout, store reconciliation or enforced paid entitlement. Keep provider activation separate from household features and recovery. |

Before a rollout, keep the deployment SHA, signed install/upgrade result, isolated restore readback and accessibility results in the private release record. Link only non-sensitive build or CI evidence here. No production deployment or signed release is implied by this document.
