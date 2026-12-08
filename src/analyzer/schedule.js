'use strict';
// Turns schedule expressions into plain English.
//   cron (Spring/Quartz 6-7 fields incl. ? L # W, Unix 5 fields), macros (@daily),
//   ISO-8601 durations (PT5M), "every 10s" / "5m", fixed delay / fixed rate in ms.

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_ABBR = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON_ABBR = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

const MACROS = {
  '@yearly': 'once a year (1 January at 00:00)', '@annually': 'once a year (1 January at 00:00)',
  '@monthly': 'on day 1 of every month at 00:00', '@weekly': 'every Sunday at 00:00',
  '@daily': 'every day at 00:00', '@midnight': 'every day at 00:00', '@hourly': 'every hour',
  '@reboot': 'once, when the application starts'
};

function plural(n, unit) { return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`; }
function pad(n) { return String(n).padStart(2, '0'); }
function listJoin(a) { return a.length <= 1 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }

function durationMs(ms) {
  ms = Number(ms);
  if (!isFinite(ms) || ms <= 0) return null;
  const units = [[86400000, 'day'], [3600000, 'hour'], [60000, 'minute'], [1000, 'second']];
  for (const [u, name] of units) if (ms % u === 0) return { n: ms / u, unit: name };
  return { n: ms, unit: 'millisecond' };
}

function fromDuration(ms, suffix) {
  const d = durationMs(ms);
  if (!d) return null;
  return plural(d.n, d.unit) + (suffix || '');
}

function parseShortDuration(s) {
  // "10s", "5m", "1h", "500ms", "2d", "1h30m", "10 seconds"
  s = String(s).trim().toLowerCase();
  const re = /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)/g;
  let m, total = 0, any = false, consumed = '';
  while ((m = re.exec(s))) {
    any = true; consumed += m[0];
    const v = parseFloat(m[1]); const u = m[2];
    if (u === 'ms' || u.startsWith('milli')) total += v;
    else if (u.startsWith('s')) total += v * 1000;
    else if (u.startsWith('m')) total += v * 60000;
    else if (u.startsWith('h')) total += v * 3600000;
    else if (u.startsWith('d')) total += v * 86400000;
  }
  if (!any || s.replace(/every|\s|,|and/g, '').length !== consumed.replace(/\s/g, '').length) return null;
  return total;
}

function parseIso(s) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(String(s).trim());
  if (!m || s.length < 3) return null;
  return ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) * 1000;
}

function dayName(v, quartz) {
  v = String(v).toUpperCase();
  if (v in DAY_ABBR) return DAYS[DAY_ABBR[v]];
  const n = parseInt(v, 10);
  if (isNaN(n)) return v;
  return DAYS[(quartz ? n - 1 : n) % 7 + (quartz && n - 1 < 0 ? 7 : 0)] || v;
}
function monthName(v) {
  v = String(v).toUpperCase();
  if (v in MON_ABBR) return MONTHS[MON_ABBR[v] - 1];
  return MONTHS[parseInt(v, 10) - 1] || v;
}

const any = f => f === '*' || f === '?' || f === undefined;
const isNum = f => /^\d+$/.test(f);

function describeDow(f, quartz) {
  const F = f.toUpperCase();
  if (F === 'MON-FRI' || (quartz ? F === '2-6' : F === '1-5')) return 'on weekdays';
  if (['SAT,SUN', 'SUN,SAT', quartz ? '1,7' : '0,6', quartz ? '7,1' : '6,0', quartz ? '' : '6,7'].includes(F)) return 'on weekends';
  let m;
  if ((m = /^(\w+)#(\d)$/.exec(F))) return `on the ${ORD[+m[2]] || m[2] + 'th'} ${dayName(m[1], quartz)} of the month`;
  if ((m = /^(\w+)L$/.exec(F))) return `on the last ${dayName(m[1], quartz)} of the month`;
  if (F === 'L') return 'on Saturdays';
  if ((m = /^(\w+)-(\w+)$/.exec(F))) return `${dayName(m[1], quartz)} through ${dayName(m[2], quartz)}`;
  if (F.includes(',')) return 'on ' + listJoin(F.split(',').map(d => dayName(d, quartz) + 's'));
  if ((m = /^(\w+|\*)\/(\d+)$/.exec(F))) return `every ${m[2]} days of the week`;
  return 'every ' + dayName(F, quartz);
}

function describeDom(f) {
  const F = f.toUpperCase(); let m;
  if (F === 'L') return 'on the last day of the month';
  if (F === 'LW') return 'on the last weekday of the month';
  if ((m = /^L-(\d+)$/.exec(F))) return `${m[1]} day${m[1] === '1' ? '' : 's'} before the last day of the month`;
  if ((m = /^(\d+)W$/.exec(F))) return `on the weekday nearest to day ${m[1]} of the month`;
  if ((m = /^(\*|\d+)\/(\d+)$/.exec(F))) return `every ${m[2]} days` + (m[1] !== '*' && m[1] !== '1' ? ` starting on day ${m[1]}` : '');
  if ((m = /^(\d+)-(\d+)$/.exec(F))) return `on days ${m[1]}–${m[2]} of the month`;
  if (F.includes(',')) return `on days ${listJoin(F.split(','))} of the month`;
  return `on day ${F} of the month`;
}

function describeMonth(f) {
  let m;
  if ((m = /^(\*|\d+)\/(\d+)$/.exec(f))) return `every ${m[2]} months`;
  if ((m = /^(\w+)-(\w+)$/.exec(f))) return `from ${monthName(m[1])} to ${monthName(m[2])}`;
  if (f.includes(',')) return 'in ' + listJoin(f.split(',').map(monthName));
  return 'in ' + monthName(f);
}

function stepOf(f) {
  const m = /^(\*|\d+)(?:-(\d+))?\/(\d+)$/.exec(f);
  return m ? { start: m[1] === '*' ? null : +m[1], end: m[2] ? +m[2] : null, step: +m[3] } : null;
}

function hourRange(h) {
  const m = /^(\d+)-(\d+)$/.exec(h);
  return m ? `from ${pad(m[1])}:00 to ${pad(m[2])}:59` : null;
}

function describeTime(sec, min, hour) {
  // returns {freq, at}
  const sStep = stepOf(sec), mStep = stepOf(min), hStep = stepOf(hour);
  const qual = [];
  if (sec === '*' || sStep) {
    let freq = sec === '*' ? 'every second' : plural(sStep.step, 'second');
    if (sStep && sStep.start) freq += ` starting at second ${sStep.start}`;
    if (isNum(min)) qual.push(`during minute ${min}`);
    else if (!any(min)) qual.push(`in minutes ${min}`);
    if (isNum(hour)) qual.push(`during the ${pad(hour)}:00 hour`);
    else if (hourRange(hour)) qual.push(hourRange(hour));
    else if (!any(hour)) qual.push(`in hours ${hour}`);
    return { freq: [freq, ...qual].join(' ') };
  }
  const secSuffix = isNum(sec) && +sec !== 0 ? ` at second ${sec}` : '';
  if (min === '*' || mStep) {
    let freq = min === '*' ? 'every minute' : plural(mStep.step, 'minute');
    if (mStep && mStep.start) freq += ` starting at minute ${mStep.start}`;
    if (isNum(hour)) qual.push(`during the ${pad(hour)}:00 hour`);
    else if (hourRange(hour)) qual.push(hourRange(hour));
    else if (hStep) qual.push(plural(hStep.step, 'hour').replace('every', 'in every'));
    else if (!any(hour)) qual.push(`at hours ${hour}`);
    return { freq: [freq + secSuffix, ...qual].join(' ') };
  }
  if (min.includes(',') && (any(hour) || hour === '*')) {
    return { freq: `every hour at minutes ${listJoin(min.split(','))}` };
  }
  if (isNum(min) && (hour === '*' || hStep || hourRange(hour))) {
    let freq = hour === '*' ? 'every hour' : hStep ? plural(hStep.step, 'hour') : 'every hour';
    if (hStep && hStep.start) freq += ` starting at ${pad(hStep.start)}:00`;
    if (+min !== 0) freq += ` at minute ${min}`;
    if (hourRange(hour)) { const m = /^(\d+)-(\d+)$/.exec(hour); freq += ` from ${pad(m[1])}:${pad(min)} to ${pad(m[2])}:${pad(min)}`; }
    return { freq: freq + secSuffix };
  }
  if (isNum(min) && (isNum(hour) || /^[\d,]+$/.test(hour))) {
    const times = hour.split(',').map(h => `${pad(h)}:${pad(min)}${isNum(sec) && +sec ? ':' + pad(sec) : ''}`);
    return { at: 'at ' + listJoin(times) };
  }
  if (/^[\d,]+$/.test(min) && isNum(hour)) {
    return { at: 'at ' + listJoin(min.split(',').map(m => `${pad(hour)}:${pad(m)}`)) };
  }
  return { freq: `at minute ${min} of hour ${hour}` };
}

function describeCron(expr) {
  const raw = String(expr).trim();
  const lower = raw.toLowerCase();
  if (MACROS[lower]) return MACROS[lower];
  const parts = raw.split(/\s+/);
  let sec, min, hour, dom, mon, dow, year, quartz = false;
  if (parts.length === 5) [min, hour, dom, mon, dow] = parts, sec = '0';
  else if (parts.length === 6) [sec, min, hour, dom, mon, dow] = parts;
  else if (parts.length === 7) { [sec, min, hour, dom, mon, dow, year] = parts; quartz = true; }
  else return null;
  if (parts.length === 6 && (dom === '?' || dow === '?') && /^[1-7](?:[-,#L]|$)/.test(dow) && /#|L/.test(dow)) quartz = true;
  const t = describeTime(sec, min, hour);
  const dayParts = [];
  const domAny = any(dom), dowAny = any(dow), monAny = any(mon);
  if (!dowAny) dayParts.push(describeDow(dow, quartz));
  if (!domAny) dayParts.push(describeDom(dom));
  if (!monAny) dayParts.push(describeMonth(mon));
  else if (!domAny && /^on (day|days|the)/.test(dayParts[dayParts.length - 1] || '')) {
    dayParts[dayParts.length - 1] = dayParts[dayParts.length - 1].replace('of the month', 'of every month');
  }
  if (year && year !== '*' && year !== '?') dayParts.push(`in ${year}`);
  let out;
  if (t.at) {
    if (!dayParts.length) out = `every day ${t.at}`;
    else {
      let d = dayParts.join(' ');
      if (/through/.test(d)) d = d.replace(/^(\w+) through (\w+)$/, '$1 through $2');
      out = `${d} ${t.at}`;
    }
  } else {
    out = t.freq + (dayParts.length ? ' ' + dayParts.join(' ').replace(/^every (\w+day)$/, 'on $1s') : '');
  }
  return out.replace(/\s+/g, ' ').trim();
}

// Main entry. kind: 'cron' | 'fixedRate' | 'fixedDelay' | 'every' | undefined
function describe(expr, kind) {
  if (expr == null || expr === '') return '';
  const s = String(expr).trim();
  if (kind === 'fixedRate' || kind === 'fixedDelay' || kind === 'initialDelay') {
    let ms = /^\d+$/.test(s) ? +s : (parseIso(s) ?? parseShortDuration(s));
    if (ms == null) return s;
    if (kind === 'fixedDelay') { const d = durationMs(ms); return d ? `${d.n} ${d.unit}${d.n === 1 ? '' : 's'} after the previous run finishes` : s; }
    return fromDuration(ms);
  }
  if (MACROS[s.toLowerCase()]) return MACROS[s.toLowerCase()];
  if (/^P/i.test(s)) { const ms = parseIso(s); if (ms) return fromDuration(ms); }
  const ev = /^every\s+(.+)$/i.exec(s);
  if (ev || kind === 'every') {
    const ms = parseShortDuration(ev ? ev[1] : s) ?? parseIso(ev ? ev[1] : s);
    if (ms) return fromDuration(ms);
  }
  if (/^\d+(\.\d+)?\s*(ms|s|m|h|d|sec|secs|seconds?|minutes?|mins?|hours?|days?)$/i.test(s)) {
    const ms = parseShortDuration(s); if (ms) return fromDuration(ms);
  }
  if (/^\d+$/.test(s) && kind !== 'cron') return fromDuration(+s);
  const c = describeCron(s);
  return c || s;
}

module.exports = { describe, describeCron, durationMs, fromDuration, parseShortDuration, parseIso };
