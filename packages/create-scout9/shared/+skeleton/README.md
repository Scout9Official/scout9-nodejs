# Scout9 OPP App

## Preview locally

Install dependencies with npm to create the `package-lock.json` used by the managed build. Commit the lockfile with the application manifest.

Run `npm run dev` to try the Workflow in your terminal. Type `/conversation` to inspect the local Conversation or `/exit` to quit. For scripted checks, pipe one Customer message per line to `npx scout9 dev` to receive JSON Workflow responses on stdout. Project console output goes to stderr. Projects created with Jest can run `npm test` for their unit tests.

```sh
npm install
npm run build -- --dest preview
node preview/app.js
```

Use a fresh staging directory on each build. The receiver accepts Workflow events over HTTP and can return ordinary replies without a developer key. Hosted macro calls require a turn credential supplied by the platform.

## Deploy

Run `npx scout9 login` to sign in to OPP in your browser. The CLI selects your sole Organization or reuses a valid saved choice. With multiple Organizations and no saved choice, select one in the terminal. Run `npx scout9 admin listOrganizations` to list choices and `npx scout9 use [organizationId]` to switch.

Read the selected Organization with `npx scout9 admin organization '["org-id"]'` or a User with `npx scout9 admin agent '["user-id"]'`. For noninteractive deployment, set `SCOUT9_USER_API_KEY` to your OPP User API key. Deployment, Workflow preview, and scoped Admin operations send `Authorization: Bearer <credential>`. With a signed-in session, the CLI includes the selected Organization. An API key supplies its own scope.

```sh
npm run deploy
```

The CLI prints the operation ID and waits for activation. Use `npx scout9 status` with the operation ID to check it later. The credential determines which User's App is deployed.
