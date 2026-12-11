# Critical-patient WhatsApp alerts (Meta WhatsApp Cloud API)

When a patient is marked critical, the doctor assigned to the patient gets a WhatsApp message via the **Meta WhatsApp Cloud API**. **Nothing is sent until you add the Meta WhatsApp settings below and switch it on.** Until then each flag records its alert as "WhatsApp not set up", and the screens say so.

## What the WhatsApp message says, and does not say

The template message holds the patient's **UHID** and the **ward and bed**, and tells the doctor to open Medicare HMS. It never contains the patient's name, the condition, or any diagnosis. Only a masked number (`******1234`) is stored with each alert; the audit log never holds a phone number or an access token.

Create and submit this template in your Meta Business Manager (WhatsApp Manager -> Message Templates, category Utility, language `en` or matching `WHATSAPP_TEMPLATE_LANG`) with 2 body parameters (`{{1}}` = UHID, `{{2}}` = ward and bed):

> Medicare HMS ALERT: Patient {{1}} ({{2}}) needs urgent attention. Open Medicare HMS to see details.

## Settings (`backend/.env`; secrets stay out of Git and out of chat)

| Setting | Meaning |
|---|---|
| `WHATSAPP_ENABLED=true` | Switches WhatsApp alerts on |
| `WHATSAPP_PROVIDER=meta` | Uses Meta WhatsApp Cloud API |
| `WHATSAPP_ACCESS_TOKEN` | Your Meta Graph API permanent / system-user token (secret) |
| `WHATSAPP_PHONE_NUMBER_ID` | Your Meta WhatsApp Business Phone Number ID |
| `WHATSAPP_TEMPLATE_NAME` | Approved Meta template name (2 body params: UHID, ward/bed) |
| `WHATSAPP_TEMPLATE_LANG` | Template language code (default `en`) |
| `WHATSAPP_API_VERSION` | Graph API version (default `v21.0`) |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Optional. Enables Meta webhook challenge (`GET /api/whatsapp/webhook`) |
| `WHATSAPP_APP_SECRET` | Optional. Verifies `X-Hub-Signature-256` on Meta webhooks (`POST /api/whatsapp/webhook`) |
| `WHATSAPP_WEBHOOK_SECRET` | Optional. Shared secret (`?token=` or `x-webhook-token`) for normalized delivery reports |
| `WHATSAPP_MAX_ATTEMPTS` | Default 4 |
| `WHATSAPP_RETRY_MINUTES` | Default `1,5,15`: the wait before attempt 2, 3 and 4 |
| `WHATSAPP_TIMEOUT_MS` | Default 8000 |
| `WHATSAPP_DEFAULT_COUNTRY_CODE` | Default 91 |
| `WHATSAPP_RESEND_COOLDOWN_MIN` | Default 5: how soon an administrator may resend an alert for the same flag |

Restart the server after changing them. `GET /api/whatsapp/status` (administrators) says whether WhatsApp alerts are ready.

## First real test

After adding the settings: `npm run whatsapp:test -- --to <your own mobile number>` from `backend/`. It sends one message with the sample values `TEST-0001` / `Test ward bed 1`, and prints Meta's message ID (`wamid...`). "Accepted" is not "delivered": check WhatsApp on the phone and the Meta webhook / dashboard.

## How alerts behave

- The flag is saved first. The WhatsApp message is queued and sent in the background, so a provider outage never blocks clinical work.
- A temporary failure (no network, timeout, HTTP 429 or 5xx) is retried after growing waits, up to the attempt limit, then shown as **failed**. A Graph API rejection (for example an unapproved template or invalid token) is final.
- A flag resolved before the message goes out cancels it.
- A doctor without a valid mobile number is shown as **no mobile**; fix the number in the staff record, then an administrator uses **Resend WhatsApp**.
- Every queue, send, retry, failure, delivery, and resend is in the audit log. Failed alerts stay on record; nothing is deleted.
- Permissions: `critical:mark` (doctors and nurses for their own patients, administrators), `critical:resolve` (doctors and administrators), `critical:read`, `whatsapp:retry` (administrators).
