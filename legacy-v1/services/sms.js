// SMS sender. SMS_PROVIDER = console (default, only logs) | twilio | msg91
const cc = () => process.env.DEFAULT_COUNTRY_CODE || '91';
const e164 = (p = '') => {
  const d = String(p).replace(/[^\d+]/g, '');
  if (d.startsWith('+')) return d;
  return '+' + (d.length === 10 ? cc() + d : d);
};

async function sendOne(phone, text) {
  const provider = (process.env.SMS_PROVIDER || 'console').toLowerCase();
  const to = e164(phone);
  if (provider === 'twilio') {
    const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: tok, TWILIO_FROM: from } = process.env;
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${tok}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: from, Body: text }),
    });
    if (!r.ok) throw new Error('Twilio: ' + (await r.text()).slice(0, 200));
  } else if (provider === 'msg91') {
    const r = await fetch('https://control.msg91.com/api/v5/flow/', {
      method: 'POST',
      headers: { authkey: process.env.MSG91_AUTH_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: process.env.MSG91_TEMPLATE_ID, recipients: [{ mobiles: to.replace('+', ''), VAR1: text }] }),
    });
    if (!r.ok) throw new Error('MSG91: ' + (await r.text()).slice(0, 200));
  } else {
    console.log(`[SMS:console] to ${to}: ${text}`);
  }
}

// recipients: [{name, phone}]. Never throws; returns per-recipient result.
async function sendMany(recipients, text) {
  const seen = new Set();
  const list = recipients.filter((r) => r.phone && !seen.has(r.phone) && seen.add(r.phone));
  return Promise.all(list.map(async (r) => {
    try { await sendOne(r.phone, text); return { name: r.name, phone: r.phone, sent: true }; }
    catch (e) { return { name: r.name, phone: r.phone, sent: false, error: e.message }; }
  }));
}
module.exports = { sendMany };
