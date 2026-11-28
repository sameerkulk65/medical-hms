// Hospital-local calendar days (the server may run in any time zone).

const DEFAULT_TIMEZONE = 'Asia/Kolkata';

function getHospitalTimeZone() {
    const configured = process.env.HOSPITAL_TIMEZONE || DEFAULT_TIMEZONE;

    try {
        new Intl.DateTimeFormat('en-US', { timeZone: configured });
        return configured;
    } catch {
        return 'UTC';
    }
}

// Offset of `timeZone` from UTC, in milliseconds, at the given instant.
function offsetMs(date, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    }).formatToParts(date);

    const v = Object.fromEntries(parts.map(part => [part.type, part.value]));

    const asUtc = Date.UTC(
        Number(v.year), Number(v.month) - 1, Number(v.day),
        Number(v.hour), Number(v.minute), Number(v.second)
    );

    return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// The UTC instant at which local midnight of y-m-d occurs in `timeZone`.
function localMidnight(year, monthIndex, day, timeZone) {
    const guess = Date.UTC(year, monthIndex, day);
    const first = guess - offsetMs(new Date(guess), timeZone);

    return new Date(guess - offsetMs(new Date(first), timeZone));
}

// [start, end) of the local day containing `now`.
function dayRangeInTimeZone(now = new Date(), timeZone = getHospitalTimeZone()) {
    const local = new Date(now.getTime() + offsetMs(now, timeZone));

    const y = local.getUTCFullYear();
    const m = local.getUTCMonth();
    const d = local.getUTCDate();

    return {
        start: localMidnight(y, m, d, timeZone),
        end: localMidnight(y, m, d + 1, timeZone)
    };
}

module.exports = { getHospitalTimeZone, dayRangeInTimeZone };
