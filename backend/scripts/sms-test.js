#!/usr/bin/env node
/*
 * Sends ONE real test SMS through MSG91, to a number you give, using the settings in backend/.env.
 *
 *   npm run sms:test -- --to 9876543210
 *
 * Run it only after you have added MSG91_AUTH_KEY and MSG91_TEMPLATE_ID and switched SMS_ENABLED=true. It uses the same
 * template and variables as a real alert (var1 = "TEST-0001", var2 = "Test ward bed 1"), so the DLT-approved template
 * must accept those values. It prints the provider's answer, never the key. It does not touch the database.
 */
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true }); } catch { /* optional */ }

const { readConfig, configProblem } = require('../src/modules/sms/sms.config');
const { normalizeNumber, mask } = require('../src/modules/sms/sms.service');
const msg91 = require('../src/modules/sms/providers/msg91');

(async () => {
    const at = process.argv.indexOf('--to');
    const config = readConfig();
    const problem = configProblem(config);

    if (problem) {
        console.error(`Not ready: ${problem}`);
        process.exitCode = 2;
        return;
    }

    const number = at > -1 ? normalizeNumber(process.argv[at + 1], config.countryCode) : null;

    if (!number) {
        console.error('Give a valid mobile number: npm run sms:test -- --to 9876543210');
        process.exitCode = 2;
        return;
    }

    try {
        const result = await msg91.send(config, { number, vars: { var1: 'TEST-0001', var2: 'Test ward bed 1' } });

        console.log(`The provider accepted the message for ${mask(number)} (request id ${result.providerMessageId}).`);
        console.log('Accepted is not the same as delivered: check the phone, and the MSG91 dashboard for the delivery report.');
    } catch (error) {
        console.error(`Failed: ${error.message}${error.retryable ? ' (a temporary problem: try again)' : ''}`);
        process.exitCode = 1;
    }
})();
