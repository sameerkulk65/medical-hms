// MSG91 "Flow" API client (POST {base}/api/v5/flow). One message to one number, using a DLT-approved template whose
// variables are var1 (the patient's UHID) and var2 (the ward and bed). The template text itself lives in the MSG91
// dashboard; it is what the telecom regulator approved.
//
// Written from MSG91's published Flow API; not yet exercised against a real MSG91 account (see docs/SMS_ALERTS.md).
// Errors carry `retryable`: a network problem, a timeout, 429 or 5xx is worth trying again; a rejection is not.

class SmsError extends Error {
    constructor(message, { retryable }) {
        super(message);
        this.name = 'SmsError';
        this.retryable = retryable;
    }
}

// number: digits with the country code, e.g. 919876543210. vars: { var1, var2 }.
async function send({ authKey, templateId, baseUrl, timeoutMs }, { number, vars }, fetchImpl = fetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;

    try {
        response = await fetchImpl(`${baseUrl}/api/v5/flow`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', authkey: authKey },
            body: JSON.stringify({ template_id: templateId, short_url: '0', recipients: [{ mobiles: number, ...vars }] }),
            signal: controller.signal
        });
    } catch (error) {
        throw new SmsError(error.name === 'AbortError' ? 'The SMS provider did not answer in time.' : 'The SMS provider could not be reached.', { retryable: true });
    } finally {
        clearTimeout(timer);
    }

    let body = null;

    try {
        body = await response.json();
    } catch {
        // an answer that is not JSON is handled by the status code below
    }

    if (response.status === 429 || response.status >= 500) throw new SmsError(`The SMS provider is busy or down (HTTP ${response.status}).`, { retryable: true });

    // MSG91 answers {"type":"success","message":"<request id>"}; an error has "type":"error". The provider's own
    // wording is shortened and never includes the auth key or the number.
    if (!response.ok || !body || body.type !== 'success') {
        const reason = body && typeof body.message === 'string' ? body.message.replace(/[0-9]{8,}/g, '[number]').slice(0, 120) : `HTTP ${response.status}`;

        throw new SmsError(`The SMS provider refused the message: ${reason}`, { retryable: false });
    }

    return { providerMessageId: String(body.message || '').slice(0, 100) || null };
}

module.exports = { send, SmsError };
