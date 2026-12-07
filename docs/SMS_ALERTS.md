# Critical-patient SMS alerts (MSG91)

When a patient is marked critical, the doctor assigned to the patient gets an SMS. **Nothing is sent until you add the MSG91 settings below and switch it on.** Until then each flag records its alert as "SMS not set up", and the screens say so.

## What the SMS says, and does not say

The message holds the patient's **UHID** and the **ward and bed**, and tells the doctor to open Medicare HMS. It never contains the patient's name, the condition or any diagnosis. Only a masked number (`******1234`) is stored with each alert; the audit log never holds a number or a key.

Register this DLT template text with MSG91 (variable 1 is the UHID, variable 2 the ward and bed). The wording can be changed, but the two variables must stay in this order:

> Medicare HMS ALERT: Patient ##var1## (##var2##) needs urgent attention. Open Medicare HMS to see details.

## Settings (`backend/.env`; secrets stay out of Git and out of chat)

| Setting | Meaning |
|---|---|
| `SMS_ENABLED=true` | Switches SMS on |
| `SMS_PROVIDER=msg91` | The only provider built |
| `MSG91_AUTH_KEY` | Your MSG91 auth key (secret) |
| `MSG91_TEMPLATE_ID` | The DLT-approved flow template id |
| `MSG91_WEBHOOK_SECRET` | Optional. Opens `/api/sms/delivery-report` for delivery reports; without it that address is closed |
| `SMS_MAX_ATTEMPTS` | Default 4 |
| `SMS_RETRY_MINUTES` | Default `1,5,15`: the wait before attempt 2, 3 and 4 |
| `SMS_TIMEOUT_MS` | Default 8000 |
| `SMS_DEFAULT_COUNTRY_CODE` | Default 91 |
| `SMS_RESEND_COOLDOWN_MIN` | Default 5: how soon an administrator may send another alert for the same flag |

Restart the server after changing them. `GET /api/sms/status` (administrators) says whether SMS is ready.

## First real test

After adding the settings: `npm run sms:test -- --to <your own mobile number>` from `backend/`. It sends one message with the sample values `TEST-0001` / `Test ward bed 1`, and prints MSG91's answer. "Accepted" is not "delivered": check the phone and the MSG91 dashboard.

## How alerts behave

- The flag is saved first. The SMS is queued and sent in the background, so a provider outage never blocks clinical work.
- A temporary failure (no network, timeout, HTTP 429 or 5xx) is retried after growing waits, up to the attempt limit, then shown as **failed**. A refusal by MSG91 (for example an unapproved template) is final.
- A flag resolved before the message goes out cancels it.
- A doctor without a valid mobile number is shown as **no mobile**; fix the number in the staff record, then an administrator uses **Send alert again**.
- Every queue, send, retry, failure and resend is in the audit log. Failed alerts stay on record; nothing is deleted.
- Permissions: `critical:mark` (doctors and nurses for their own patients, administrators), `critical:resolve` (doctors and administrators), `critical:read`, `sms:retry` (administrators). They reach an existing database only through `scripts/upgrade-permissions.js --apply`; until then administrators can use everything and other roles cannot.

## Known limits

- The MSG91 request follows MSG91's published Flow API but has **not been tried against a real account**. The automated tests use a fake MSG91 server, which proves this application's behaviour (queueing, retries, privacy), not that MSG91 accepts the request.
- The delivery-report endpoint accepts `{ "requestId", "status": "DELIVERED" | "FAILED", "error" }`. How MSG91's own report format maps onto that must be confirmed with a real account.
- The alerted doctor is chosen when the patient is marked critical (the patient's current assigned doctor, else the admitting doctor). Changing the doctor afterwards is not supported: resolve the flag and mark again.
- India: SMS to Indian numbers needs a DLT entity registration, sender id and approved template. That registration is outside the application.
