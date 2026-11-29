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

// Readable device and browser from a stored User-Agent string, for the "my
// sessions" screen. Only these coarse labels leave the server, never the raw header.
function describeAgent(agent) {
    const text = String(agent || '');
    const device = /iPhone|iPad|iPod/.test(text) ? 'iPhone/iPad'
        : /Android/.test(text) ? 'Android'
        : /Windows/.test(text) ? 'Windows'
        : /Macintosh|Mac OS/.test(text) ? 'Mac'
        : /Linux|X11/.test(text) ? 'Linux'
        : text ? 'Other device' : 'Unknown device';
    const browser = /Edg(e|A|iOS)?\//.test(text) ? 'Edge'
        : /OPR\/|Opera/.test(text) ? 'Opera'
        : /Firefox|FxiOS/.test(text) ? 'Firefox'
        : /Chrome|CriOS/.test(text) ? 'Chrome'
        : /Safari/.test(text) ? 'Safari'
        : text ? 'Other browser' : 'Unknown browser';

    return { device, browser, label: `${browser} on ${device}` };
}

// Approximate address: the last part is hidden (203.0.113.x, 2001:db8:1::) so the
// screen shows roughly where a session is from without a full address.
function approximateIp(ip) {
    const text = String(ip || '').replace(/^::ffff:/i, '');

    if (!text) return null;
    if (text === '::1' || text === '127.0.0.1') return 'This computer (local)';
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return `${text.split('.').slice(0, 3).join('.')}.x`;
    if (text.includes(':')) return `${text.split(':').filter(Boolean).slice(0, 3).join(':')}::`;

    return null;
}

module.exports = { deviceClass, emailTag, describeAgent, approximateIp };
