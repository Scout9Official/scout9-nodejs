# SDK review for Middleware — private runtime state and public OpenAPI

Date: 2026-11-10  
Related Middleware task: `JE-SCHEMA-SDK-001`  
Status: local SDK corrections verified; Middleware REST projection and producer reconciliation remain open.

This review supersedes the earlier handoff suggesting public Workflow read fields. **Private Workflow, result, receipt, correction and contact-proof data must remain outside OpenAPI and generated admin models.** No additional public schema fields are requested.

## Generated admin contract

`packages/admin/src/api.ts` matches Middleware's `openapi-generator/bin/nodejs/api.ts` byte-for-byte, SHA-256 `be93c7b092e079cd9be675ee5c529bbc94e9d8362dd258864ba240de7f6f2422`. This review did not edit that file or the existing admin manifest changes. The admin source typecheck passes.

The app public Message schema now accepts the optional path-derived `id`, consistent with regenerated admin models. Conversation `$id` remains optional; scalar channel and the optional SDK-only `channelProps` container remain separate from stored document shapes. Required update target identity remains required. Retired channel-resolution metadata is removed from the app public schema. No stored identity or Message applicability field was introduced.

## Confirmed SDK findings and corrections

- The earlier runtime extension preserved Workflow state but omitted the other named private Conversation fields. Workflow events still parsed Messages with the public schema. Added explicit private transport schemas and a `RuntimeMessageSchema`; internal event parsing now retains the reviewed Conversation and Message inventory below.
- Spirits' shallow `updateConversation` merge was not the field-loss source. Its merge algorithm and applicability semantics remain unchanged. Runtime state, callbacks and authored types now use `RuntimeConversation` and `RuntimeMessage`.
- Spirits passed internal objects directly to public contextualizer, generator and transformer callbacks. Added `toPublicConversation` and `toPublicMessage` projections at those boundaries. A transformer response for the same Message ID is merged with the corresponding internal source metadata so public projection does not erase private state.
- A real `Scout9Test.send` regression reproduced `TypeError: contextualizer is not a function`. The helper and development template omitted contextualizer/transformer callbacks required by Spirits. Added that wiring. Helper Workflow entry points and the development-template local Workflow callback now validate with the internal `WorkflowEventSchema`.
- A mocked `core.run` regression confirmed automatic forwarding of private state through public `runPlatform`. That request now uses `PublicWorkflowEventSchema` via `toPublicWorkflowEvent`. Internal server Workflow parsing continues to use `WorkflowEventSchema` and preserves private state.
- Standalone generation helper and development-template generation requests also project Messages. `Scout9Test.generate` no longer sends the undeclared `convo` object; its legacy `conversation.$customer` override maps to the public `customerIdOrPhoneOrEmail` field. Other legacy Conversation override fields are not sent.
- The earlier progress fix remains: one optional `StatusCallback` on `CustomerSpiritCallbacks`, no stored progress checklist property. Authored sources feed regenerated app declarations. The generator now trims generated trailing whitespace; declarations were not hand-patched.

## Explicit mapping inventory

Children inherit their private parent's boundary. These schemas map internal transport data; they are not copies of the full Firestore document validators.

| Internal paths | Mapping and boundary |
| --- | --- |
| Conversation `$workflow`, `workflow.value`, `workflow.complete`, `workflow.items.*` | Private runtime. Items retain `order`, `content`, `complete`, optional `applicable`, optional/nullable requirements (`name`, `condition`) and tasks. |
| `workflow.items.*.$workflow`, `$result`, `$source`, `$action` | Private server-owned frozen references, independent of current routing. No Action execution/success inference. |
| Conversation `$business`, `__test`, `__testMetadata` | Private runtime. Test metadata retains `userPhone`, `userName`, optional `userEmail`, `twilioPhone`, `scout9Email`, `generationLimit`; no generation-limit default is added. |
| Conversation `overrideOnCreated`; `customerEmail`, `customerName`, `customerPhone`, `customerPhoto`; `userEmail`, `userName`, `userPhone`, `userPhoto` | Private runtime hook override and denormalized profile/search fields. |
| Conversation `forwardedResponse` | Private runtime receipt (`observedAt`, `source`, `$message`) or existing legacy timestamp. |
| `forwardedResponse.proof` | Private server-owned `schemaVersion`, actor (`kind`, `$authUser`, `source`), `status`, `handoffAt`. Retention/shape validation does not authenticate an actor or establish human contact. |
| Message `$workflowActions`, `generated`, `ignoreProcess`, `replyTo`, `contextLoaded` | Private runtime references, processing indicators/guards and timestamp. |
| Message `channelProps` | Private runtime provider metadata: `platformMessageId`, `globalMessageId`, `smsMessageSid`, `from`, `to`. Distinct from the public Conversation container. |
| Message `contentEdited`, `contentEditedContext`, `contentEditedInsertWorkflowActions`, `contentEditedPriorTasks`, `contentEditedRemoveWorkflowActions`, `contentEditedTask`, `contentEditedTaskLastUpdate` | Private runtime correction/training metadata; never substituted for customer-visible content. |
| Message `workflowResults` | Private server-owned receipt. Retains `$user`, context/action observations, Workflow/business-key identity, frozen measurements and optional Action invocation metadata. Measurements retain `$result`, `$source`, `$entity`, `$field`, label, optional direction, value, unit, currency and aggregation. Action metadata retains `$action`, `toolCallId`, `observedAt`, `$inputMessage`, ingress. |
| Message `receipt` | Private runtime observation/error/context metadata and current `channel` or legacy `environment` transport. Frozen `$user`, `providerMessageKey`, `deliveryStatus`, and historical `metricsDeliveryScope` are private server evidence. No delivery outcome is inferred. |
| Private timestamps | ISO strings, including fractional precision, or explicit `{_seconds, _nanoseconds}` / `{seconds, nanoseconds}` JSON shapes. Middleware still owns storage/SDK adaptation; no native Firestore dependency or timestamp backfill is added. |

All new private schemas name their paths explicitly. Unknown fields are stripped; no new `any` or blanket passthrough is used as a preservation fix. Raw legacy `$metricsResultEvidence`, `$metricsActionResults`, `metricsCompletionBinding`, undeclared debug fields and retired `channelProps.channelResolutionPath` are outside this inventory. Middleware compatibility adapters remain responsible for such historical forms.

Public `ConversationSchema`, `MessageSchema`, `PublicWorkflowEventSchema`, and the public app/admin aliases exclude these private paths. Public Conversation channel properties are projected through the three named fields (`subject`, `platformEmailThreadId`, `smsMessageSid`). The YAML allows additional properties; unreviewed extras are deliberately not automatically forwarded by this SDK projection.

Public context/metadata containers and intentional Message text retain their documented behavior. These adapters classify the named schema paths; they do not recursively determine privacy for arbitrary data placed inside those public containers.

`applicable` preserves true, false and missing independently of completion/fraction. Completed legacy items do not acquire verdicts. Frozen references never become proof of Action success. Receipt shape validation is not authentication, caller write authority, result capture validation, size/conflict enforcement or authorization; those remain server-owned.

## Verification

From `/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app`:

```sh
npm run generate:types
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand tests/runtime tests/testing-tools tests/macros/events.test.js
npm run test:types
```

Results: **6 suites / 62 tests passed**, plus strict consumer type fixtures. Those fixtures resolve `@scout9/admin` to the current generated TypeScript source, use the regenerated app bundle, and keep `skipLibCheck` for dependency declarations. This is not a full repository TypeScript check.

From `/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/admin`:

```sh
node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit --incremental false --composite false
```

Admin source typecheck passed. `git diff --check` and syntax checks for the development template and private schemas passed.

Coverage includes true/false/missing verdicts, unchanged-fraction schema patches, completed legacy items, frozen origins, private inventory JSON round trips, legacy receipt/timestamp shapes, optional model identities, required callback/endpoint targets, callback typing, actual Spirits callback-state reconstruction, public request/reply filtering, matched transformer round trips, real `Scout9Test.send/workflow/generate` calls, and a mocked `runPlatform` request. API callbacks are synthetic; no model/provider/auth call is made.

Spirits does not produce Workflow verdict patches; unchanged-fraction Workflow patches are tested at the schema boundary, with actual Spirits tests covering retained state through unrelated patches. Development-template changes were source-reviewed and syntax-checked; no generated server boot, simulator run or live REST round trip was performed.

| Component | Observed version |
| --- | --- |
| SDK source baseline | `cb1863c71c79d6083227f68bba06a50ce61bdc28`, plus local working-tree changes |
| App source / installed workspace link | `1.0.0-alpha.1.1.3` / same manifest version |
| Admin source / installed workspace link | `1.0.0-alpha.0.0.72` / same manifest version |
| Middleware declared app / admin | `^1.0.0-alpha.1.1.1` / `^1.0.0-alpha.0.0.67` |
| Node / TypeScript / Zod | `v24.15.0` / `5.3.3` / `3.22.4` |
| Jest / dts-buddy | `29.7.0` / `0.4.4` |

Workspace links resolve to local package directories. These versions do not prove that built CommonJS artifacts, installed external copies or published packages contain the source corrections. No publishing, dependency bump, external repository synchronization, deployment, shared conversion/backfill or shared-data write was performed.

## Remaining Middleware work

1. **Complete the explicit REST response/write projection review.** Conversation GET still spreads the stored object returned by `withoutPrivateContactProof`. Removing only the proof does not exclude the other newly documented private paths. The generated public contract does not automatically filter runtime responses. No live disclosure is claimed by this source review.
2. Reconcile the inventory above with actual internal event producers and boundary adapters. SDK schemas can preserve only the fields those producers supply; these tests do not prove that every Middleware producer emits the full inventory.
3. Confirm public `runPlatform` execution obtains any needed private state from trusted server state or an explicitly reviewed internal transport. The SDK now filters that public REST call. Do not add private state to public YAML to restore it.
4. Review any additional provider properties that need transport before adding explicit SDK mappings. No additional generated-admin sync is requested by this return.

## Sources and receipts

- [SDK receipt: exact commands, versions, inventory and current source hashes](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/middleware-schema-review.json)
- [Private transport schemas](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/runtime/schemas/private-state.js), [Conversation schemas](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/runtime/schemas/conversation.js), [Message schemas](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/runtime/schemas/message.js), [Workflow schemas](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/runtime/schemas/workflow.js)
- [Spirits](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/testing-tools/spirits.js), [test helper](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/testing-tools/dev.js), [public platform request](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/core/index.js), [server template](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/core/templates/app.js)
- [Authored types](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/src/public.d.ts), [generator](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/scripts/generate-dts.js), [generated app declarations](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/types/index.d.ts)
- [Private boundary and real-entry tests](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/tests/runtime/private-state.test.js), [Workflow tests](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/tests/runtime/conversation.test.js), [Spirits tests](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/tests/testing-tools/spirits.test.js), [consumer type fixtures](/Users/patrick/Documents/Scout9/Code/scout9-nodejs/packages/app/tests/types/conversation.ts)
- [Middleware visibility convention](/Users/patrick/Documents/Scout9/Code/jumpstart-middleware/functions/src/schemas/conversations/README.md), [Conversation authority](/Users/patrick/Documents/Scout9/Code/jumpstart-middleware/functions/src/schemas/conversations/conversation.ts), [Message authority](/Users/patrick/Documents/Scout9/Code/jumpstart-middleware/functions/src/schemas/conversations/message.ts), [REST projection implementation](/Users/patrick/Documents/Scout9/Code/jumpstart-middleware/functions/src/public-api/public-api-service.ts), [public YAML](/Users/patrick/Documents/Scout9/Code/jumpstart-middleware/openapi-generator/openapi.yaml)

## Publish build follow-up

The subsequent app publish attempt at `1.0.0-alpha.1.1.4` failed before upload: `postbuild` TypeScript validation could not resolve declarations for the authored JavaScript schema imports (`TS7016`). Enabled JavaScript imports for type inference and scoped compilation to app source, declarations and type fixtures, excluding the historical example installation. `checkJs` remains false; declaration validation remains enabled. `test:types` now runs the full package check before consumer fixtures.

The full build, strengthened type checks and all 62 regression tests pass. All four CommonJS package entries load, the built event schema preserves private state, and a pack dry-run includes every export target (82 files). Current local app/admin manifest versions are `1.0.0-alpha.1.1.4` / `1.0.0-alpha.0.0.73`; these user changes were retained. No publishing was performed by this review. Updated commands and source hashes are in the JSON receipt.

## Separately authorized publication

Patrick subsequently authorized publishing. npm accepted `@scout9/app@1.0.0-alpha.1.1.4` with tag `alpha` after browser authentication; the final command exited successfully. The full build and typecheck had passed before upload. npm initially reported asynchronous processing; subsequent registry verification returned the published version and matching artifact SHA-1. Upload SHA-1: `6c3bf0b7f7bc1c2364479310bd5669216cbd261d`. No Middleware dependency update or deployment was performed.

Patrick subsequently requested the `latest` tag. Ran `npm dist-tag add @scout9/app@1.0.0-alpha.1.1.4 latest`; npm confirmed success, and registry verification shows `latest` points to `1.0.0-alpha.1.1.4`. The existing `alpha` tag also remains on that version.
