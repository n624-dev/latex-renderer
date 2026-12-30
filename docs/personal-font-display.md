# B20 offline personal font review

The [review controller](../packages/client-core/src/personal-fonts.ts) and
[translations](../packages/client-core/src/personal-font-messages.ts) are
shared by two injected test surfaces. Neither entry point imports an offline
adapter. No flag, environment variable, session field or saved preference
enables it. There is no default transport, acquisition or registration.

## Mounts

- In [browser tests](../tests/browser/personal-fonts.browser.ts), pass
  [personalFontPanel(client)](../apps/admin-web/src/browser/app/personal-fonts.ts)
  as the last argument to `installRender`, `installProjects` or `fontCheck`.
  The existing check supplies the entry point, engine, ordered font choices
  and sample, or the project and saved revision with its sample. Changing
  the check, closing the dialog or losing access discards the controls.
- In [terminal tests](../tests/cli-personal-fonts.test.ts),
  [personalFontCommand](../apps/cli/src/personal-fonts.ts) builds a separate
  command tree with the same check arguments and selection validation.
  Supply an in-memory terminal whose read ends when its signal aborts.
  A fresh answer selects preview (1), confirmation (2), lookup (3) or
  cancellation (0). Blank input and EOF exit. The harness accepts no Job
  target. It has no configured client, machine output, history or retry.
- Use one authenticated test client per owner. The first three methods
  match the [offline HTTP client](personal-font-http.md). Inject
  `result(view, signal?)` separately. It must read only the receipt bound
  to this owner, reference and digest and return `committed` or `unknown`.
  No lookup endpoint is required by this display change.

## Review lifetime

The [contract](font-supply-contract.md#personal-confirmation-details-and-outcomes-b11-b2021)
defines the complete private plan. Display only validated fields and an
absolute UTC deadline. Keep the original view in memory and compare it
and the check input again before confirmation. A new prompt invalidates
old controls. Expiry excludes the deadline itself. A late preview is
cancelled if its reference arrives after dismissal.

An attempt, a rejection, a lost response and cancellation during submission
leave registration unknown. Never repeat confirmation. A separate explicit
lookup may still work after the confirmation deadline, subject to receipt
retention. Only a committed result leads to guidance to select the fonts,
check again and save a new revision. There is no automatic selection,
revision write or render. Discarding the review also discards lookup access.
Never log the view, credentials, check input or raw failures.
