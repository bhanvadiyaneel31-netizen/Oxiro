# Oxiro

Oxiro is a multi-tenant WhatsApp Business SaaS application for teams that manage customer conversations and business messaging from a shared workspace. It integrates with the Meta WhatsApp Business Platform Cloud API.

> **Project status:** Active development. Features and setup requirements may change. Check the source code, tests, and [architecture reference](ARCHITECTURE.md) for the current implementation status. The architecture document is a living engineering reference and may contain dated planning notes.

## What it does

The current codebase includes the following product areas:

- **Authentication and workspaces** — user sign-in, tenant context, API-key access, and role-based permissions.
- **Team inbox** — customer conversations, message history, assignment, internal notes, human replies, and live updates.
- **Contacts and customer profiles** — contact records and customer context.
- **WhatsApp templates** — template management and synchronization with Meta.
- **Campaigns** — audience-based campaign creation, scheduling, dispatch, pause/resume, and delivery tracking.
- **Customer segments** — audience filtering and segment previews.
- **Orders and commerce** — order records and revenue-related workspace views.
- **Responses and follow-ups** — response tracking and follow-up tasks.
- **Auto replies** — configurable keyword and automated response rules.
- **WhatsApp onboarding and settings** — business account connection and phone-number configuration.

Availability of individual capabilities depends on configuration, Meta account eligibility, and the current implementation. Reports and analytics should be treated as planned unless the relevant implementation is present in the current source.

## Architecture

Oxiro is maintained as a modular monolith:

- **Frontend:** React 19, TypeScript, Vite.
- **Backend:** Node.js, TypeScript, Express.
- **Primary data store:** MongoDB / MongoDB Atlas.
- **Background processing:** Redis and BullMQ.
- **Messaging integration:** Meta WhatsApp Business Platform Cloud API.
- **Realtime updates:** Server-Sent Events (SSE).

MongoDB is the authoritative store for business data. Redis and BullMQ support transient queueing, coordination, and caching; they are not a second source of business truth.

Tenant isolation and server-side authorization are core security requirements. Do not rely on frontend visibility controls as access control.

See [ARCHITECTURE.md](ARCHITECTURE.md) and [AGENTS.md](AGENTS.md) for more detail.

## Repository layout

```text
.
├── backend/       # Express API, domain services, workers, and backend tests
├── frontend/      # React application and frontend tests
├── ARCHITECTURE.md
├── AGENTS.md
└── LICENSE
```

## Prerequisites

Install the following before running the application:

- Node.js (use a currently supported LTS release compatible with the package manifests).
- npm.
- A MongoDB instance (local or MongoDB Atlas).
- Redis for queue and coordination features.
- Meta developer / WhatsApp Business Platform credentials for live WhatsApp integration.

Use local development credentials and test accounts. Do not use production credentials for local testing.

## Getting started

1. Clone the repository:

   ```bash
   git clone https://github.com/bhanvadiyaneel31-netizen/Oxiro.git
   cd Oxiro
   ```

2. Install dependencies for the workspace packages:

   ```bash
   npm install
   npm --prefix backend install
   npm --prefix frontend install
   ```

3. Configure the backend environment using the variable names and validation rules referenced by the backend configuration and source code. Keep secrets in a local, untracked environment file. At minimum, configure the MongoDB connection and Redis connection required by the services you intend to run. Configure Meta credentials and the WhatsApp webhook verification/signature settings only when testing the integration.

4. Start the backend:

   ```bash
   npm run dev
   ```

5. In a second terminal, start the frontend:

   ```bash
   npm run dev:frontend
   ```

The frontend and backend ports, proxy settings, and required environment variables are defined by the current Vite and backend configuration. Consult those files if your local setup differs.

## Useful commands

Run these from the repository root unless noted otherwise.

| Command | Purpose |
|---|---|
| `npm run dev` | Start the backend development supervisor |
| `npm run dev:backend:stable` | Start the backend directly with tsx |
| `npm run dev:frontend` | Start the Vite frontend |
| `npm run build:backend` | Build / type-check the backend TypeScript project |
| `npm run build:frontend` | Build the frontend |
| `npm --prefix backend test` | Run the backend test command |
| `npm --prefix backend run test:all` | Run the broader backend test runner |
| `npm --prefix frontend test` | Run frontend tests |
| `npm --prefix frontend run typecheck` | Type-check the frontend |

Some tests require local services or test-specific configuration. Review the relevant test setup before running them.

## Security and responsible messaging

- Never commit `.env` files, access tokens, app secrets, webhook secrets, encryption keys, credentials, or customer data.
- Keep tenant ownership and authorization checks on the server for every tenant-owned operation.
- Preserve webhook authenticity checks, idempotency, consent records, opt-out enforcement, and approved-template / messaging-window rules.
- Send messages only to recipients who have provided the required consent, and honor opt-out requests.
- Use mocks, fixtures, and test accounts when developing integrations. Do not send real customer messages from tests.
- Report suspected vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening an issue or pull request. Keep changes focused, add or update tests, and document any behavior or configuration changes.

## License

Oxiro is distributed under the [MIT License](LICENSE).
