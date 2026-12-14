# Oxiro Frontend Web Application

Modern Single-Page Application (SPA) built with **React 19**, **TypeScript**, and **Vite 8.3** for the Oxiro WhatsApp SaaS platform.

For complete system architecture, see [ARCHITECTURE.md](../ARCHITECTURE.md).

---

## 🧭 Navigation Modules

1. **Dashboard** (`DashboardView.tsx`): Paid revenue KPIs, order volume, active conversations, and WhatsApp channel health.
2. **Team Inbox** (`TeamInbox.tsx`): Live chat thread, message composer, canned response shortcuts, and real-time Server-Sent Events (SSE).
3. **Responses & Tasks** (`ResponsesView.tsx`): Classified customer responses (intent & sentiment) and actionable follow-up tasks.
4. **Auto Replies** (`AutoRepliesView.tsx`): Keyword trigger rule builder, business-hours policies, and dry-run simulator.
5. **Contacts & Leads** (`ContactsView.tsx`): Contact ledger, marketing consent tracking, opt-out management, and Customer 360 drawer.
6. **Audience Segments** (`SegmentsView.tsx`): Rule-based contact filtering, tag inclusion/exclusion, and live preview drawer.
7. **Broadcast Campaigns** (`CampaignsView.tsx`): Campaign wizard, audience selector, safety preflight check, test send, and dispatch grace period.
8. **Templates** (`TemplatesView.tsx`): Meta WhatsApp template synchronization, category management, and variable configuration.
9. **Orders & Commerce** (`OrdersView.tsx`): E-commerce order tracking, status state machine, and revenue calculation.
10. **Settings & Channel** (`SettingsView.tsx`): WhatsApp Embedded Signup, Cloud API phone number registration, and team provisioning.

---

## 🚀 Getting Started

### 1. Prerequisites
- **Node.js**: v22.x or higher
- **npm**: v10.x or higher
- Backend running at `http://localhost:5001`

### 2. Installation
```bash
cd frontend
npm install
```

### 3. Development Server
```bash
npm run dev
```
Access the application at `http://localhost:3000`.

### 4. Build & Typecheck
```bash
# Typecheck
npm run typecheck

# Production build
npm run build
```

### 5. Running Tests
```bash
# Run Vitest test suites (14 test files, 69 tests)
npm test
```
