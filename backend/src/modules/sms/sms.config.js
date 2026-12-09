// SMS settings, read from the environment each time they are needed (so tests and a restart pick up changes).
// Nothing here is ever logged or returned by the API: only whether SMS is switched on and complete.
//
//   SMS_ENABLED               "true" to switch SMS on
//   SMS_PROVIDER              "msg91" (the only provider built)
//   MSG91_AUTH_KEY            MSG91 account auth key (secret)
//   MSG91_TEMPLATE_ID         the DLT-approved flow template id from the MSG91 dashboard
//   MSG91_BASE_URL            optional, default https://control.msg91.com
//   MSG91_WEBHOOK_SECRET      optional, shared secret for delivery reports (without it the endpoint is closed)
//   SMS_MAX_ATTEMPTS          default 4
//   SMS_RETRY_MINUTES         default "1,5,15" (wait before attempt 2, 3, 4 ...)
//   SMS_TIMEOUT_MS            default 8000
//   SMS_DEFAULT_COUNTRY_CODE  default 91
//   SMS_RESEND_COOLDOWN_MIN   default 5 (how soon an administrator may send another alert for the same flag)
const num = (value, fallback, min, max) => {
    const parsed = Number.parseInt(value, 10);

    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

function readConfig(env = process.env) {
    const retryMinutes = String(env.SMS_RETRY_MINUTES || '1,5,15').split(',').map(item => Number.parseFloat(item)).filter(item => Number.isFinite(item) && item > 0);

    return {
        enabled: String(env.SMS_ENABLED || '').toLowerCase() === 'true',
        provider: String(env.SMS_PROVIDER || 'msg91').toLowerCase(),
        authKey: env.MSG91_AUTH_KEY || '',
        templateId: env.MSG91_TEMPLATE_ID || '',
        baseUrl: String(env.MSG91_BASE_URL || 'https://control.msg91.com').replace(/\/+$/, ''),
        webhookSecret: env.MSG91_WEBHOOK_SECRET || '',
        maxAttempts: num(env.SMS_MAX_ATTEMPTS, 4, 1, 10),
        retryMinutes: retryMinutes.length ? retryMinutes : [1, 5, 15],
        timeoutMs: num(env.SMS_TIMEOUT_MS, 8000, 1000, 60000),
        countryCode: String(env.SMS_DEFAULT_COUNTRY_CODE || '91').replace(/\D/g, '') || '91',
        resendCooldownMinutes: num(env.SMS_RESEND_COOLDOWN_MIN, 5, 0, 1440)
    };
}

// Why SMS cannot be sent right now, or null when it can.
function configProblem(config = readConfig()) {
    if (!config.enabled) return 'SMS is switched off (SMS_ENABLED is not true).';
    if (config.provider !== 'msg91') return 'SMS_PROVIDER must be msg91.';
    if (!config.authKey) return 'MSG91_AUTH_KEY is not set.';
    if (!config.templateId) return 'MSG91_TEMPLATE_ID is not set.';

    return null;
}

module.exports = { readConfig, configProblem };
