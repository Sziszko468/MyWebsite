# Permissions and approvals

## Who may do what

| | Administrator | Editor |
| --- | --- | --- |
| Open the Automation Center, read automations and runs (`system:read`) | yes | no (the screen says so, the API answers 403) |
| Create, edit, switch, approve, run, evaluate (`system:write`) | yes | no |
| The type's own data permission (`requests:read`, `requests:write`, `clients:read`, `system:read`) | needed as well to create, approve, switch on and run that type | — |
| Read the `automation` section of the business analytics | yes (`system:read`) | no |

The permissions are read from the administrator's **current** role at every request and again **at the start of every run**: a scheduled run acts for the automation's owner
(the administrator who last switched it on); if that account is gone or disabled the run is skipped with `owner_missing`, if its role lost a permission with `permission_lost`.
A run page hides what was found from a role that may not read that type's data (and from anyone when the type is no longer in the registry). A check that makes changes (the proposal
type) asks again before each proposal whether the administrator it acts for may still do it, so a role taken away while it runs stops it at the next proposal (the run says
`permission_lost`, or lists what was proposed before and `permissionLost: true`). Pause, withdraw, disable and cancel need `system:write` only: they make an automation do less.

## Life cycle

```
draft ──activate──▶ active (read-only types)
draft ──activate──▶ awaiting_approval ──approve──▶ active (proposal type)
awaiting_approval ──withdraw──▶ draft
active ⇄ paused (pause / resume; a resume of the proposal type with an invalid approval goes back to awaiting_approval)
any but cancelled ──disable──▶ disabled ──activate──▶ active / awaiting_approval
any but cancelled ──cancel──▶ cancelled (final)
active ──3 failed runs in a row──▶ paused (repeated_failures, by the server)
```

- Every step sends the version the person saw; another version is refused (`409 version_changed`), and two screens cannot both win (conditional update on status and version).
- Pause, switch off, cancel and back-to-draft ask in a confirmation dialog first; "Run now" asks too (and says how many proposals the proposal type may create).
- Disabling and cancelling keep every run and the whole history. Nothing is ever deleted; a cancelled automation can never run or be switched on again.
- **No silent reactivation:** nothing switches an automation on by itself. A pause after failures, a disable or a cancel stays until a person acts.

## The approval

Only the proposal class needs an approval. It is bound to:

- the automation's **version**, and
- its **configuration fingerprint**: sha256 of the canonical `{ version of the format, type, parameters, schedule }`.

The approve request must carry both (`{ version, configHash, confirm: true }`) and the screen enables the button only after the explicit confirmation "I reviewed this
configuration (version N) and approve that it runs as shown above". The server checks the role, the type permission, the status, the version and the fingerprint again
(`409 configuration_changed` if anything differs).

- **Any change of the parameters or the schedule** makes a new version, withdraws the approval (history line `approval_invalidated`) and puts the automation back to "waiting for
  approval". The screen shows "The approval of version N no longer matches this configuration." Changing it back to exactly what had been approved is a new version again: the old
  approval does not come back, and a person approves again.
- **A change of the label alone** is a new version but not a change of what was approved (the fingerprint covers the type, the parameters and the schedule): a valid approval moves to the
  new version and the automation keeps running, active or paused.
- **Disabling** clears the approval: switching it on again needs a new one.
- **Every real run** re-checks that the stored approval matches the current version and fingerprint (`approval_not_valid` otherwise).
- The proposals the automation creates are separate PROMPT 33 proposals: each is approved one by one on the Automation page, with that system's own payload hash, re-check at
  execution and audit. Approving the automation does **not** approve its proposals.

## History and audit

Every life-cycle move is a line in `automation_events` (append-only, enforced by database triggers) and in `audit_log` (`automation.<kind>`); runs write
`automation.run` / `automation.run_skipped`, an administrator's evaluation writes `automation.evaluated`. Previews write no audit line of a run.
