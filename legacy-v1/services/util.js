const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const IST = 'Asia/Kolkata';
// 'YYYY-MM-DD' for a Date in hospital local time (IST)
const ymd = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(d);
const hourIST = (d = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: '2-digit', hour12: false }).format(d)) % 24;
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const SHIFTS = [['Morning', '06:00-14:00'], ['Evening', '14:00-22:00'], ['Night', '22:00-06:00']];
// Which roster slot is running now, and which comes next. After midnight the Night shift belongs to yesterday's roster.
function shiftNow(now = new Date()) {
  const h = hourIST(now), today = ymd(now);
  if (h >= 6 && h < 14) return { cur: { date: today, shift: 'Morning' }, next: { date: today, shift: 'Evening' } };
  if (h >= 14 && h < 22) return { cur: { date: today, shift: 'Evening' }, next: { date: today, shift: 'Night' } };
  const nightDate = h >= 22 ? today : addDays(today, -1);
  return { cur: { date: nightDate, shift: 'Night' }, next: { date: h >= 22 ? addDays(today, 1) : today, shift: 'Morning' } };
}
module.exports = { wrap, ymd, addDays, shiftNow, SHIFTS, IST };
