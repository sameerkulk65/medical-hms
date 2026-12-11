#!/usr/bin/env node
/*
 * Verifies the SMTP configuration in backend/.env and sends ONE test email.
 *
 *   npm run smtp:test -- --to your-email@gmail.com
 *
 * Never prints SMTP_PASS or other secrets.
 */
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true }); } catch { /* optional */ }

const { getMailConfig, isMailConfigured, missingMailSettings } = require('../src/config/env');
const { sendMail } = require('../src/utils/mailer');

function readTargetArg(argv) {
    const args = argv.slice(2);
    const at = args.indexOf('--to');

    if (at > -1 && args[at + 1]) return args[at + 1];

    const eq = args.find(arg => arg.startsWith('--to='));

    if (eq) return eq.slice(5);

    return args.find(arg => !arg.startsWith('-')) || '';
}

(async () => {
    if (!isMailConfigured()) {
        console.error(`Not ready: missing ${missingMailSettings().join(', ')} in backend/.env.`);
        process.exitCode = 2;
        return;
    }

    const to = String(readTargetArg(process.argv) || '').trim();

    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        console.error('Give a recipient email: node backend/scripts/smtp-test.js --to your-email@gmail.com (or: npm --prefix backend run smtp:test -- your-email@gmail.com)');
        process.exitCode = 2;
        return;
    }

    const mail = getMailConfig();

    try {
        await sendMail({
            to,
            subject: 'Medicare HMS SMTP test',
            text: `SMTP email is working for Medicare HMS.\nPublic URL: ${mail.publicUrl}\n`
        });
        console.log(`Test email accepted by ${mail.host}:${mail.port} for ${to}. Check the inbox (and spam folder).`);
    } catch (error) {
        console.error(`Failed: ${error.message || 'Could not send test email.'}`);
        process.exitCode = 1;
    }
})();
