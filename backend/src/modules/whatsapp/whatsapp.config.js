// WhatsApp settings (Meta WhatsApp Cloud API), read from the environment each time they are needed.
// Nothing here is ever logged or returned by the API: only whether WhatsApp is switched on and complete.
//
//   WHATSAPP_ENABLED               "true" to switch WhatsApp alerts on
//   WHATSAPP_PROVIDER              "meta" (the built-in Meta WhatsApp Cloud API provider)
//   WHATSAPP_ACCESS_TOKEN          Meta Graph API permanent / system-user access token (secret)
//   WHATSAPP_PHONE_NUMBER_ID       Meta WhatsApp Business Phone Number ID
//   WHATSAPP_TEMPLATE_NAME         Approved Meta WhatsApp template name (2 body params: UHID, ward/bed)
//   WHATSAPP_TEMPLATE_LANG         Template language code, default "en"
//   WHATSAPP_API_VERSION           Graph API version, default "v21.0"
//   WHATSAPP_GRAPH_BASE_URL        Optional, default "https://graph.facebook.com"
//   WHATSAPP_WEBHOOK_VERIFY_TOKEN  Optional, Meta webhook verification token for GET /api/whatsapp/webhook
//   WHATSAPP_APP_SECRET            Optional, Meta App Secret to verify X-Hub-Signature-256 on POST /api/whatsapp/webhook
//   WHATSAPP_WEBHOOK_SECRET        Optional, shared secret (?token= or x-webhook-token) for webhook delivery reports
//   WHATSAPP_MAX_ATTEMPTS          Default 4
//   WHATSAPP_RETRY_MINUTES         Default "1,5,15" (wait before attempt 2, 3, 4 ...)
//   WHATSAPP_TIMEOUT_MS            Default 8000
//   WHATSAPP_DEFAULT_COUNTRY_CODE  Default 91
//   WHATSAPP_RESEND_COOLDOWN_MIN   Default 5 (how soon an administrator may send another alert for the same flag)

const num = (value, fallback, min, max) => {
    const parsed = Number.parseInt(value, 10);

    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

function readConfig(env = process.env) {
    const retryMinutes = String(env.WHATSAPP_RETRY_MINUTES || '1,5,15')
        .split(',')
        .map(item => Number.parseFloat(item))
        .filter(item => Number.isFinite(item) && item > 0);

    return {
        enabled: String(env.WHATSAPP_ENABLED || '').toLowerCase() === 'true',
        provider: String(env.WHATSAPP_PROVIDER || 'meta').toLowerCase(),
        accessToken: env.WHATSAPP_ACCESS_TOKEN || '',
        phoneNumberId: String(env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
        templateName: String(env.WHATSAPP_TEMPLATE_NAME || '').trim(),
        templateLang: String(env.WHATSAPP_TEMPLATE_LANG || 'en').trim() || 'en',
        apiVersion: String(env.WHATSAPP_API_VERSION || 'v21.0').trim() || 'v21.0',
        graphBaseUrl: String(env.WHATSAPP_GRAPH_BASE_URL || 'https://graph.facebook.com').replace(/\/+$/, ''),
        webhookVerifyToken: env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '',
        appSecret: env.WHATSAPP_APP_SECRET || '',
        webhookSecret: env.WHATSAPP_WEBHOOK_SECRET || '',
        maxAttempts: num(env.WHATSAPP_MAX_ATTEMPTS, 4, 1, 10),
        retryMinutes: retryMinutes.length ? retryMinutes : [1, 5, 15],
        timeoutMs: num(env.WHATSAPP_TIMEOUT_MS, 8000, 1000, 60000),
        countryCode: String(env.WHATSAPP_DEFAULT_COUNTRY_CODE || '91').replace(/\D/g, '') || '91',
        resendCooldownMinutes: num(env.WHATSAPP_RESEND_COOLDOWN_MIN, 5, 0, 1440)
    };
}

// Why WhatsApp alerts cannot be sent right now, or null when ready.
function configProblem(config = readConfig()) {
    if (!config.enabled) return 'WhatsApp alerts are switched off (WHATSAPP_ENABLED is not true).';
    if (config.provider !== 'meta') return 'WHATSAPP_PROVIDER must be meta.';
    if (!config.accessToken) return 'WHATSAPP_ACCESS_TOKEN is not set.';
    if (!config.phoneNumberId) return 'WHATSAPP_PHONE_NUMBER_ID is not set.';
    if (!config.templateName) return 'WHATSAPP_TEMPLATE_NAME is not set.';

    return null;
}

module.exports = { readConfig, configProblem };
