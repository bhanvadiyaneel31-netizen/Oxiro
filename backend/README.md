# Wababa / Oxiro WhatsApp Cloud API Webhook Backend

Production-style local WhatsApp Webhook server built with **Node.js**, **TypeScript**, and **Express** for integrating with the official **Meta WhatsApp Business Platform Cloud API**.

---

## 🏗️ Architecture

```text
Meta WhatsApp Cloud API
        ↓
Express Webhook Route (/webhooks/whatsapp)
        ↓
Webhook Controller (verifyWebhook / handleWebhook)
        ↓
Webhook Service (Payload validation & safe parsing)
        ↓
Future Event Processor (Pluggable modules)
   ├── Contact / CRM Creation
   ├── Conversation Session Storage
   ├── Message Storage (MongoDB)
   ├── Automation Engine (Chatbots & Triggers)
   ├── Auto Responses
   ├── Quality Monitor & Delivery Tracking
   └── Immutable Audit Log
```

---

## 📁 Project Structure

```text
backend/
├── src/
│   ├── server.ts                             # Express application & middleware setup
│   ├── routes/
│   │   └── whatsapp.webhook.ts               # GET & POST webhook route definitions
│   ├── controllers/
│   │   └── whatsappWebhook.controller.ts    # Request handling & HTTP response logic
│   ├── services/
│   │   └── whatsappWebhook.service.ts       # Payload parser, idempotency & event stubs
│   └── utils/
│       └── logger.ts                         # Structured timestamped logger
├── .env                                      # Local environment secrets (gitignored)
├── .env.example                              # Environment template
├── package.json                              # Node dependencies and scripts
├── tsconfig.json                             # TypeScript compiler configuration
└── README.md                                 # Documentation and testing guide
```

---

## 🚀 Getting Started

### 1. Prerequisites
- **Node.js**: v18.0.0 or higher
- **npm**: v9.0.0 or higher
- **ngrok**: (For forwarding public HTTPS to your localhost)

### 2. Installation
Navigate into the `backend` folder and install dependencies:

```bash
cd backend
npm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Open `.env` and verify your settings:

```env
PORT=5000
WHATSAPP_WEBHOOK_VERIFY_TOKEN=wababa_secure_verify_token_2026
META_APP_ID=
META_APP_SECRET=
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_BUSINESS_ACCOUNT_ID=
WHATSAPP_PHONE_NUMBER_ID=
```

> **Note:** Never commit real secrets or tokens to source control.

### 4. Run Development Server
Start the server in live-reload mode using `tsx`:

```bash
npm run dev
```

Expected output:
```text
[2026-10-03T09:45:00.000Z] [INFO] 🚀 Wababa WhatsApp SaaS Backend running on http://localhost:5000
[2026-10-03T09:45:00.001Z] [INFO] 📡 Webhook URL: http://localhost:5000/webhooks/whatsapp
[2026-10-03T09:45:00.002Z] [INFO] 🔒 Verify Token configured: YES
```

---

## 🧪 Local Testing with curl

### 1. Test Webhook Verification (GET)

#### Success Case (Token matches - HTTP 200 with challenge echo):
```bash
curl -X GET "http://localhost:5000/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wababa_secure_verify_token_2026&hub.challenge=1158201444"
```
**Expected Response:** `1158201444` (HTTP 200)

#### Failure Case (Invalid token - HTTP 403 Forbidden):
```bash
curl -i -X GET "http://localhost:5000/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=1158201444"
```
**Expected Response:** HTTP 403 Forbidden with error JSON.

---

### 2. Test Customer Incoming Message (POST)
Send a simulated text message from customer `+16315551234` saying `"Hi Wababa"`:

```bash
curl -X POST "http://localhost:5000/webhooks/whatsapp" \
  -H "Content-Type: application/json" \
  -d '{
    "object": "whatsapp_business_account",
    "entry": [
      {
        "id": "100609346426371",
        "changes": [
          {
            "value": {
              "messaging_product": "whatsapp",
              "metadata": {
                "display_phone_number": "15550254483",
                "phone_number_id": "100609346426371"
              },
              "contacts": [
                {
                  "profile": {
                    "name": "Jane Doe"
                  },
                  "wa_id": "16315551234"
                }
              ],
              "messages": [
                {
                  "from": "16315551234",
                  "id": "wamid.HBgLMTYzMTU1NTEyMzQxODcyNxUCMRIA",
                  "timestamp": "1695000000",
                  "type": "text",
                  "text": {
                    "body": "Hi Wababa"
                  }
                }
              ]
            },
            "field": "messages"
          }
        ]
      }
    ]
  }'
```
**Expected Response:** `EVENT_RECEIVED` (HTTP 200)
**Terminal Output:**
```json
[INFO] 📩 [WhatsApp Incoming Message Received] {
  "messaging_product": "whatsapp",
  "display_phone_number": "15550254483",
  "phone_number_id": "100609346426371",
  "wa_id": "16315551234",
  "from": "16315551234",
  "sender_name": "Jane Doe",
  "message_id": "wamid.HBgLMTYzMTU1NTEyMzQxODcyNxUCMRIA",
  "timestamp": "1695000000",
  "message_type": "text",
  "text_body": "Hi Wababa"
}
```

---

### 3. Test Message Delivery Status Update (POST)
Send a simulated status callback (`delivered`):

```bash
curl -X POST "http://localhost:5000/webhooks/whatsapp" \
  -H "Content-Type: application/json" \
  -d '{
    "object": "whatsapp_business_account",
    "entry": [
      {
        "id": "100609346426371",
        "changes": [
          {
            "value": {
              "messaging_product": "whatsapp",
              "metadata": {
                "display_phone_number": "15550254483",
                "phone_number_id": "100609346426371"
              },
              "statuses": [
                {
                  "id": "wamid.HBgLMTYzMTU1NTEyMzQxODcyNxUCMRIA",
                  "status": "delivered",
                  "timestamp": "1695000010",
                  "recipient_id": "16315551234",
                  "conversation": {
                    "id": "CONVERSATION_ID_123",
                    "origin": {
                      "type": "user_initiated"
                    }
                  }
                }
              ]
            },
            "field": "messages"
          }
        ]
      }
    ]
  }'
```

---

## 🌐 Exposing Localhost via ngrok

Meta requires a publicly accessible **HTTPS** URL to deliver webhooks.

### Step 1: Start ngrok
In a separate terminal window, run:
```bash
ngrok http 5000
```

### Step 2: Copy your Forwarding HTTPS URL
ngrok will display something like:
```text
Forwarding   https://abc1-23-45-67.ngrok-free.app -> http://localhost:5000
```
Your public webhook URL is:
```text
https://abc1-23-45-67.ngrok-free.app/webhooks/whatsapp
```

---

## ⚙️ Meta WhatsApp Cloud API Configuration

1. Log in to the [Meta for Developers](https://developers.facebook.com/) portal.
2. Select your App.
3. In the left navigation menu, expand **WhatsApp** and click **Configuration**.
4. In the **Webhook** section, click **Edit**.
5. Fill in the fields:
   - **Callback URL**: `https://YOUR-NGROK-URL.ngrok-free.app/webhooks/whatsapp`
   - **Verify token**: `wababa_secure_verify_token_2026` (must match your `WHATSAPP_WEBHOOK_VERIFY_TOKEN` in `.env`)
6. Click **Verify and Save**. Meta will immediately send a `GET` request. If your server is running, verification will succeed.
7. Under **Webhook fields**, click **Manage** and subscribe to:
   - **`messages`** (Essential: captures messages, statuses, errors, media)

---

## ✅ End-to-End Verification Checklist

- [ ] `npm run dev` running on port 5000
- [ ] `ngrok http 5000` running with active HTTPS tunnel
- [ ] Meta Configuration saved: Callback URL and Verify token verified with green checkmark
- [ ] Subscribed to the `messages` webhook field in Meta dashboard
- [ ] Open WhatsApp on your personal phone and send **"Hi"** to your WhatsApp Business test number
- [ ] **Observe terminal**:
  1. Meta sends `POST /webhooks/whatsapp`
  2. Server responds with `EVENT_RECEIVED` (HTTP 200) within 1 second
  3. Terminal logs: `📩 [WhatsApp Incoming Message Received]` with phone number, sender name, message ID, and `text_body: "Hi"`
