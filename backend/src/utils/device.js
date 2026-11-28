const crypto = require('crypto');

// Coarse device class from the User-Agent, for sign-in diagnostics only
// ("Android", "iPhone", "Windows desktop"). The raw header is not stored.
function deviceClass(req) {
    const agent = String((req && req.get && req.get('user-agent')) || '');

    if (/iPhone|iPad|iPod/.test(agent)) return 'iPhone/iPad';
    if (/Android/.test(agent)) return 'Android';
    if (/Windows/.test(agent)) return 'Windows desktop';
    if (/Macintosh|Mac OS/.test(agent)) return 'Mac';
    if (/Linux|X11/.test(agent)) return 'Linux desktop';

    return agent ? 'other browser' : 'unknown client';
}

// A short non-reversible tag of an email address, so repeated attempts can be
// recognised without storing the address itself.
function emailTag(email) {
    return crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex').slice(0, 8);
}

module.exports = { deviceClass, emailTag };
