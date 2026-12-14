# Oxiro WhatsApp Cloud API SaaS Backend

Enterprise-grade multi-tenant WhatsApp Webhook & Automation Server built with **Node.js**, **Express 4.21**, **TypeScript**, and **MongoDB Atlas** for integrating with the official **Meta WhatsApp Business Platform Cloud API**.

For complete system architecture, database models, and API specifications, see [ARCHITECTURE.md](../ARCHITECTURE.md).

---

## 🏗️ Architecture Summary

```text
Meta WhatsApp Cloud API
        ↕ (Webhooks & Graph API v22.0)
Express API Gateway (Port 5001 • Helmet • CORS • JWT/API Key RBAC)
        ↕
Modular Domain Services
   ├── Authentication & Tenants (auth.routes.ts, auth.middleware.ts)
   ├── Team Inbox & Handoff (inbox.routes.ts, inboxEvents.service.ts)
   ├── Broadcast Campaigns (campaign.routes.ts, campaign.service.ts)
   ├── Template Management (template.routes.ts, templateSync.service.ts)
   ├── Audience Segments (segment.routes.ts, segment.controller.ts)
   ├── Customer 360 & Contacts (contact.routes.ts, contact.controller.ts)
   ├── E-Commerce Orders (order.routes.ts, order.service.ts)
   ├── Customer Responses (response.routes.ts, responseCorrelation.service.ts)
   ├── Follow-up Tasks (followUp.routes.ts, followUp.service.ts)
   └── Auto Replies & Keywords (autoReply.routes.ts, autoReply.service.ts)
        ↕
Persistence & Infrastructure
   ├── MongoDB Atlas: 21 tenant-isolated collections (Primary Datastore)
   ├── Redis & BullMQ: Rate limits, distributed cooldown, oxiro-outbound worker pool
   └── Realtime Server-Sent Events (SSE) broadcasting to Team Inbox
```

---

## 🚀 Getting Started

### 1. Prerequisites
- **Node.js**: v22.x or higher
- **npm**: v10.x or higher
- **MongoDB**: Replica set (rs0) or Atlas cluster
- **Redis**: v6.x or v7.x

### 2. Installation
Navigate into the `backend` folder and install dependencies:

```bash
cd backend
npm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env` (run this from the `backend` directory):

```bash
cp .env.example .env
```

The example file includes the local settings below. Generate unique values for the JWT, encryption, and webhook secrets; do not use sample or production credentials:
- `PORT=5001`
- `NODE_ENV=development`
- `FRONTEND_URL=http://localhost:3000`
- `MONGODB_URI=mongodb://127.0.0.1:27017/oxiro?replicaSet=rs0`
- `REDIS_HOST=127.0.0.1` and `REDIS_PORT=6379` (or optionally `REDIS_URL=redis://127.0.0.1:6379`)
- `JWT_SECRET=your_jwt_secret_min_32_characters`
- `CREDENTIAL_ENCRYPTION_KEY=64_character_hex_key`
- `WHATSAPP_WEBHOOK_VERIFY_TOKEN=your_verify_token`

> **Note:** Never commit real secrets or tokens to source control.

### 4. Run Development Server
```bash
npm run dev
```

### 5. Running Tests
```bash
# Compile and run precompiled dist security & feature tests
npm run build
node scripts/run_dist_tests.js test/auto_reply.test.ts

# Run all 23 backend test suites
npm test
```

### 6. Health & Readiness Probes
- `GET /health/live`: Process liveness probe.
- `GET /health/ready`: Database connectivity readiness probe.
- `GET /health`: Complete operational status and backlog metrics.
