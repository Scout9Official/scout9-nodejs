# @scout9/app
*(soon to be renamed to @scout9/pmt)*

Application runtime to deploy and drive your [PMT's](https://scout9.com) custom conversational logic.

`npm create scout9@latest my-app`

* Chatbots 🤮
* One on One Communication 😎
* Scale? 🤷‍
* 💎 [Scout9's PMT](https://scout9.com)

Scout9's Persona Model Transform (PMT) **guarantees** to craft auto generated messages into your words, so that you can spend less time typing repetitive messages and more time on more pressing customer interactions.

**Note**: If your PMT cannot guarantee to transform a particular message in your own words, it will forward the conversation to you to handle personally. 

### Commands
* `npm install -g scout9`
* `scout9 dev`
* `scout9 build`
* `scout9 deploy`

`opp` is an alias for `scout9`. An App can have one root `opp.yaml`, `opp.json`, or `opp.js`. The initial settings are `{}`. A JavaScript manifest uses a default export and runs as project code on the developer machine. The build stages the validated settings as `opp.json` for all three formats.

Run `scout9 dev` to send local Customer messages and see App replies. Type `/conversation` to inspect the turn history or `/exit` to quit. Pipe one Customer message per line to `scout9 dev` to receive one JSON Workflow response per turn.

`opp dev` uses your saved `opp use` selection as the Organization in the local Conversation. Pass `opp dev --organization <id>` to override it for one run without changing the saved choice. Without a selection or override, the local Conversation has no Organization. This selection requires no network request.

If you selected Jest when creating the project, run `npm test` to run your automated tests. To diagnose a saved Entity model, use `scout9 admin parseEntityModel` with the Entity ID and parse request.

Use `scout9 admin organization '["org-id"]'` to read the selected Organization's profile and Context. Use `scout9 admin agent '["user-id"]'` to read a User and `scout9 admin entityRow '["catalog","row-42"]'` to read one Entity row. Pass arguments as a JSON array in generated Admin method order. Use `null` to skip an optional query argument before supplying a later one.

### Managed App authentication

Run `npx scout9 login` to sign in to OPP in your browser. Use `--web-origin` to override the OPP Web origin. The CLI selects your sole Organization or reuses a saved choice that is still available. If there are multiple Organizations and no valid saved choice, the CLI asks you to choose. In a noninteractive shell, pass `--organization <id>` to select after sign-in.

- `scout9 admin listOrganizations` lists the Organizations available to your account.
- `scout9 use [organizationId]` switches Organizations without another browser sign-in.
- `scout9 logout` clears the saved OPP session. Your Organization preference is remembered for your next sign-in.

The CLI renews the saved OPP session automatically. Scoped commands send `Authorization: Bearer <credential>` and `X-Organization-Id`. For automation, set `SCOUT9_USER_API_KEY` to your OPP User API key. OPP derives the scope from the key.

For local sign-in, start Web and the Functions emulator, then run `npx scout9 login --web-origin http://localhost:3000`. Use Web’s existing test-user sign-in. The CLI pairs that browser flow with the Functions emulator on port 5001 and makes the signed-in User active for subsequent commands. The CLI saves one active sign-in, and the Organization preference is tied to that User. Commands such as `deploy`, `status`, and `admin` continue to target hosted v1.

### Future support for external Entity rows

An Organization could register an Entity whose rows live outside OPP. The platform would own its catalog, schema, and NLP configuration, and would route supported row operations to the registered App adapter. For the built-in Customer Entity, external rows would still preserve the platform Customer identity used by Conversations. Release binding, authorization, supported operations, and timeout behavior need a separate contract before enabling this capability.
