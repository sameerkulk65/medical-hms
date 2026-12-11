#!/usr/bin/env node
/*
 * Sends ONE real test WhatsApp template message through Meta WhatsApp Cloud API,
 * using the settings in backend/.env.
 *
 *   npm run whatsapp:test -- --to 9876543210
 *
 * Run it only after setting WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID,
 * WHATSAPP_TEMPLATE_NAME, and WHATSAPP_ENABLED=true. It uses the same template
 * parameters as a real alert ({{1}} = "TEST-0001", {{2}} = "Test ward bed 1").
 * It prints Meta's response id, never the access token, and does not touch the database.
 */
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true }); } catch { /* optional */ }

const { readConfig, configProblem } = require('../src/modules/whatsapp/whatsapp.config');
const { normalizeNumber, mask } = require('../src/modules/whatsapp/whatsapp.service');
const metaProvider = require('../src/modules/whatsapp/providers/meta');

function readTargetArg(argv) {
    const args = argv.slice(2);
    const at = args.indexOf('--to');

    if (at > -1 && args[at + 1]) return args[at + 1];

    const eq = args.find(arg => arg.startsWith('--to='));

    if (eq) return eq.slice(5);

    return args.find(arg => !arg.startsWith('-')) || '';
}

(async () => {
    const config = readConfig();
    const problem = configProblem(config);

    if (problem) {
        console.error(`Not ready: ${problem}`);
        process.exitCode = 2;
        return;
    }

    const rawTarget = readTargetArg(process.argv);
    const number = rawTarget ? normalizeNumber(rawTarget, config.countryCode) : null;

    if (!number) {
        console.error('Give a valid mobile number: node backend/scripts/whatsapp-test.js --to 9876543210 (or: npm --prefix backend run whatsapp:test -- 9876543210)');
        process.exitCode = 2;
        return;
    }

    try {
        const result = await metaProvider.send(config, { number, vars: { var1: 'TEST-0001', var2: 'Test ward bed 1' } });

        console.log(`WhatsApp Cloud API accepted the message for ${mask(number)} (message id ${result.providerMessageId}).`);
        console.log('Accepted is not the same as delivered: check WhatsApp on the phone and the webhook/Meta dashboard.');
    } catch (error) {
        console.error(`Failed: ${error.message}${error.retryable ? ' (a temporary problem: try again)' : ''}`);
        process.exitCode = 1;
    }
})();
