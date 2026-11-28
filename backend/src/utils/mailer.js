const { getMailConfig, isMailConfigured, missingMailSettings } = require('../config/env');

// Sends email through the SMTP provider configured in the environment
// (SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM).
// Nothing is faked: when the settings are missing, nothing is sent and callers
// are told so. Message contents are never logged.

let transport = null;
let transportKey = '';

function getTransport() {
    const mail = getMailConfig();
    const key = [mail.host, mail.port, mail.secure, mail.user].join('|');

    if (!transport || key !== transportKey) {
        const nodemailer = require('nodemailer');

        transport = nodemailer.createTransport({
            host: mail.host,
            port: mail.port,
            secure: mail.secure,
            ...(mail.user ? { auth: { user: mail.user, pass: mail.pass } } : {}),
            connectionTimeout: 15000,
            greetingTimeout: 15000,
            socketTimeout: 20000
        });
        transportKey = key;
    }

    return transport;
}

async function sendMail({ to, subject, text, html }) {
    if (!isMailConfigured()) {
        const error = new Error(`Email is not configured (missing ${missingMailSettings().join(', ')}).`);

        error.code = 'EMAIL_NOT_CONFIGURED';

        throw error;
    }

    await getTransport().sendMail({ from: getMailConfig().from, to, subject, text, html });
}

module.exports = { sendMail, isMailConfigured, missingMailSettings };
