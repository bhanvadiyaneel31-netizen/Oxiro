# Oxiro

Oxiro is a multi-tenant WhatsApp Business CRM and automation platform built around the official Meta WhatsApp Business Platform Cloud API.

The repository contains a React + TypeScript frontend and a Node.js + Express + TypeScript backend. The backend uses MongoDB for persistence and Redis/BullMQ for background processing.

> **Project status:** Active development. Interfaces, APIs, configuration, and deployment requirements may change. Do not use this repository as a production deployment without completing your own security, privacy, compliance, and operational review.

## Main areas

- Team inbox and customer conversations
- Contacts, leads, and audience segments
- WhatsApp templates and campaigns
- Auto-replies and follow-up tasks
- Orders, reporting, and workspace settings
- Multi-tenant account and team management

Feature availability and implementation status should be verified in the source code; this list describes the intended product scope.

## Technology

- Frontend: React, TypeScript, Vite
- Backend: Node.js, Express, TypeScript
- Data: MongoDB / Mongoose
- Background jobs: Redis and BullMQ
- Messaging integration: Meta WhatsApp Business Platform Cloud API

## Prerequisites

- Node.js 22 or later
- npm 10 or later
- MongoDB
- Redis

Some backend features may require MongoDB replica-set capabilities. Review the backend documentation and configuration before setting up your environment.

## Local development

1. Clone the repository.
2. Install backend dependencies:
   ```bash
   cd backend
   npm install
   cp .env.example .env
   ```
3. Edit `backend/.env` with local MongoDB/Redis settings and credentials for your own Meta developer app. Generate fresh JWT and encryption secrets; never use example values.
4. In one terminal, start the backend from the repository root:
   ```bash
   npm run dev
   ```
5. In a second terminal, install and start the frontend:
   ```bash
   cd frontend
   npm install
   npm run dev
   ```

Use only test accounts and test data while developing. Do not connect a production WhatsApp Business Account or send real customer messages during local verification.

## Useful checks

From the repository root:

```bash
npm run build:backend
npm run build:frontend
```

Backend tests and frontend checks are documented in [backend/README.md](backend/README.md) and [frontend/README.md](frontend/README.md). Check the relevant package scripts before running migrations or end-to-end tests.

## Configuration and secrets

- Copy `backend/.env.example` to `backend/.env`.
- Never commit `.env` files, access tokens, app secrets, encryption keys, database credentials, customer data, or production logs.
- Treat any credential that has ever been committed to a public repository as compromised and rotate it.
- Use isolated development databases and Redis instances.

## Security

Read [SECURITY.md](SECURITY.md) before reporting a vulnerability. Do not publish exploit details or sensitive customer information in public issues.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the proposed contribution workflow.

## License

A license has not yet been added. Until the project owner adds an explicit license, no permission is granted to use, modify, or redistribute this code beyond rights provided by applicable law.
