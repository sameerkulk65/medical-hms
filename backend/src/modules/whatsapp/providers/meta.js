// Meta WhatsApp Cloud API client (POST {graphBaseUrl}/{apiVersion}/{phoneNumberId}/messages).
// Sends one approved template message to one doctor's WhatsApp number with two body variables:
//   {{1}} = patient's UHID
//   {{2}} = ward and bed
// No patient name, diagnosis, or condition ever leaves the hospital.
//
// Errors carry `retryable`: a network problem, timeout, HTTP 429 or 5xx is retried; a Graph API rejection is final.

class WhatsappError extends Error {
    constructor(message, { retryable }) {
        super(message);
        this.name = 'WhatsappError';
        this.retryable = retryable;
    }
}

// number: digits with the country code, e.g. 919876543210. vars: { var1, var2 }.
async function send(
    { accessToken, phoneNumberId, templateName, templateLang, apiVersion, graphBaseUrl, timeoutMs },
    { number, vars },
    fetchImpl = fetch
) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;

    const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: number,
        type: 'template',
        template: {
            name: templateName,
            language: { code: templateLang || 'en' },
            components: [
                {
                    type: 'body',
                    parameters: [
                        { type: 'text', text: String(vars.var1 || '') },
                        { type: 'text', text: String(vars.var2 || '') }
                    ]
                }
            ]
        }
    };

    try {
        response = await fetchImpl(`${graphBaseUrl}/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                Accept: 'application/json'
            },
            body: JSON.stringify(payload),
            signal: controller.signal
        });
    } catch (error) {
        throw new WhatsappError(
            error.name === 'AbortError'
                ? 'WhatsApp Cloud API did not answer in time.'
                : 'WhatsApp Cloud API could not be reached.',
            { retryable: true }
        );
    } finally {
        clearTimeout(timer);
    }

    let body = null;

    try {
        body = await response.json();
    } catch {
        // non-JSON answer handled by status check below
    }

    if (response.status === 429 || response.status >= 500) {
        throw new WhatsappError(`WhatsApp Cloud API is busy or down (HTTP ${response.status}).`, { retryable: true });
    }

    const messageId = body && Array.isArray(body.messages) && body.messages[0] ? body.messages[0].id : null;

    if (!response.ok || !messageId) {
        const rawReason = body && body.error && typeof body.error.message === 'string'
            ? body.error.message
            : body && typeof body.message === 'string'
                ? body.message
                : `HTTP ${response.status}`;
        const reason = rawReason.replace(/[0-9]{8,}/g, '[number]').slice(0, 120);

        throw new WhatsappError(`WhatsApp Cloud API refused the message: ${reason}`, { retryable: false });
    }

    return { providerMessageId: String(messageId).slice(0, 100) || null };
}

module.exports = { send, WhatsappError };
