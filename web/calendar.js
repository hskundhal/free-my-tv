/*
 * Google Calendar under the clock (Home Settings → Calendar, or calendar_urls in config.properties): each calendar's
 * "secret address in iCal format", read every 15 minutes, and its events of the next 60 days, repeating ones expanded,
 * for the home screen to show the next few. ES5, as the rest of web/: no library reads iCal on these TVs.
 *
 * Times: UTC ones ("...Z") are converted; ones with a TZID are taken as the TV's own time (Google writes the
 * calendar's time zone, the same as the TV's for a calendar kept where the TV is). Repeats: DAILY, WEEKLY (BYDAY),
 * MONTHLY (the day of the month, or BYDAY such as 2TU or -1FR), YEARLY, with INTERVAL, COUNT, UNTIL, EXDATE and
 * moved or cancelled occurrences (RECURRENCE-ID). Other rules show their first occurrence only, never wrong dates.
 */
var Calendar = (function () {
  'use strict';

  var EVERY = 15 * 60000, AHEAD = 60 * 86400000, DAY = 86400000, MAX_STEPS = 3000;
  var WEEKDAYS = {SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6};
  var upcoming = [], listeners = [];

  /** The feed's lines, a folded line (one starting with a space or a tab) joined to the one before. */
  function lines(text) {
    var raw = text.split(/\r?\n/), out = [];
    for (var i = 0; i < raw.length; i++) {
      var line = raw[i];
      if ((line.charAt(0) === ' ' || line.charAt(0) === '\t') && out.length) out[out.length - 1] += line.substring(1);
      else if (line) out.push(line);
    }
    return out;
  }

  /** "20261105T140000Z", "20261105T090000" or "20261105" (a whole day): {at, day}, or null. */
  function time(value) {
    var m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value);
    if (!m) return null;
    var y = +m[1], mo = +m[2] - 1, d = +m[3];
    if (!m[4]) return {at: new Date(y, mo, d).getTime(), day: true};
    if (m[7]) return {at: Date.UTC(y, mo, d, +m[4], +m[5], +m[6]), day: false};
    return {at: new Date(y, mo, d, +m[4], +m[5], +m[6]).getTime(), day: false};
  }

  /** "PT1H30M", "P1D", "P2W": milliseconds. */
  function duration(value) {
    var m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
    if (!m) return 0;
    var ms = ((+m[2] || 0) * 7 + (+m[3] || 0)) * DAY + ((+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
    return m[1] === '-' ? -ms : ms;
  }

  function text(value) {
    return value.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');
  }

  /** "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=...": {freq, interval, count, until, byDay: [{n, day}], other}. */
  function rule(value) {
    var r = {freq: '', interval: 1, count: 0, until: 0, byDay: [], other: false}, parts = value.split(';');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('='), k = kv[0], v = kv[1] || '';
      if (k === 'FREQ') r.freq = v;
      else if (k === 'INTERVAL') r.interval = Math.max(1, +v || 1);
      else if (k === 'COUNT') r.count = +v || 0;
      else if (k === 'UNTIL') { var u = time(v); r.until = u ? u.at + (u.day ? DAY - 1 : 0) : 0; }
      else if (k === 'BYDAY') {
        var days = v.split(',');
        for (var j = 0; j < days.length; j++) {
          var m = /^([+-]?\d+)?([A-Z]{2})$/.exec(days[j]);
          if (m && WEEKDAYS[m[2]] !== undefined) r.byDay.push({n: m[1] ? +m[1] : 0, day: WEEKDAYS[m[2]]});
        }
      } else if (k !== 'WKST') r.other = true;   // BYMONTHDAY, BYSETPOS...: not followed
    }
    return r;
  }

  /** The feed's events: {uid, title, start, end, length, rule, exdates, recurrence, cancelled}. */
  function parse(feed) {
    var out = [], ev = null, all = lines(feed);
    for (var i = 0; i < all.length; i++) {
      var line = all[i];
      if (line === 'BEGIN:VEVENT') { ev = {title: '', exdates: [], recurrence: null}; continue; }
      if (line === 'END:VEVENT') {
        if (ev && ev.start) {
          ev.length = ev.end ? ev.end.at - ev.start.at : ev.length || (ev.start.day ? DAY : 0);
          out.push(ev);
        }
        ev = null;
        continue;
      }
      var colon = line.indexOf(':');
      if (!ev || colon < 0) continue;
      var name = line.substring(0, colon).split(';')[0], value = line.substring(colon + 1);
      if (name === 'SUMMARY') ev.title = text(value);
      else if (name === 'UID') ev.uid = value;
      else if (name === 'DTSTART') ev.start = time(value);
      else if (name === 'DTEND') ev.end = time(value);
      else if (name === 'DURATION') ev.length = duration(value);
      else if (name === 'RRULE') ev.rule = rule(value);
      else if (name === 'STATUS') ev.cancelled = value === 'CANCELLED';
      else if (name === 'RECURRENCE-ID') { var r = time(value); ev.recurrence = r ? r.at : null; }
      else if (name === 'EXDATE') {
        var list = value.split(',');
        for (var x = 0; x < list.length; x++) { var t = time(list[x]); if (t) ev.exdates.push(t.at); }
      }
    }
    return out;
  }

  /** at's date `days` days, `months` months and `years` years on, at the same time of day (as DST moves it). */
  function shift(at, years, months, days) {
    var d = new Date(at);
    return new Date(d.getFullYear() + years, d.getMonth() + months, d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds()).getTime();
  }

  /** In the month of `at`, the n-th (or, n < 0, n-th last) `day` of the week, at at's time; or null. */
  function nthWeekday(at, n, day) {
    var d = new Date(at), y = d.getFullYear(), m = d.getMonth(), last = new Date(y, m + 1, 0).getDate(), hits = [];
    for (var i = 1; i <= last; i++) if (new Date(y, m, i).getDay() === day) hits.push(i);
    var pick = n > 0 ? hits[n - 1] : hits[hits.length + n];
    return pick ? new Date(y, m, pick, d.getHours(), d.getMinutes(), d.getSeconds()).getTime() : null;
  }

  /** One period's starts (the step-th week, month...) of a repeating event, in order; null past what's followed. */
  function starts(ev, step) {
    var r = ev.rule, s = ev.start.at, k = step * r.interval, out = [], i;
    if (r.other) return step ? null : [s];
    if (r.freq === 'DAILY') return [shift(s, 0, 0, k)];
    if (r.freq === 'WEEKLY') {
      if (!r.byDay.length) return [shift(s, 0, 0, 7 * k)];
      var weekStart = shift(s, 0, 0, 7 * k - ((new Date(s).getDay() + 6) % 7));   // that week's Monday (WKST=MO)
      for (i = 0; i < r.byDay.length; i++) out.push(shift(weekStart, 0, 0, (r.byDay[i].day + 6) % 7));
      return out.sort(function (a, b) { return a - b; });
    }
    if (r.freq === 'MONTHLY') {
      var month = shift(new Date(new Date(s).getFullYear(), new Date(s).getMonth(), 1, new Date(s).getHours(), new Date(s).getMinutes()).getTime(), 0, k, 0);
      if (!r.byDay.length) {
        var day = new Date(s).getDate(), at = shift(s, 0, k, 0);
        return new Date(at).getDate() === day ? [at] : [];   // the 31st: only months that have one
      }
      for (i = 0; i < r.byDay.length; i++) {
        var hit = r.byDay[i].n ? nthWeekday(month, r.byDay[i].n, r.byDay[i].day) : null;
        if (hit) out.push(hit);
      }
      return out.sort(function (a, b) { return a - b; });
    }
    if (r.freq === 'YEARLY') {
      var y = shift(s, k, 0, 0);
      return new Date(y).getDate() === new Date(s).getDate() ? [y] : [];   // February 29th: leap years only
    }
    return step ? null : [s];
  }

  /** ev's occurrences overlapping [from, to): [{at, end, day, title}], minus EXDATEs and moved ones (`moved`). */
  function occurrences(ev, from, to, moved) {
    var out = [];
    function add(at) {
      if (at + ev.length > from && at < to && ev.exdates.indexOf(at) < 0 && !moved[ev.uid + '|' + at]) {
        out.push({at: at, end: at + ev.length, day: ev.start.day, title: ev.title});
      }
    }
    if (!ev.rule) { add(ev.start.at); return out; }
    var n = 0, step = 0, r = ev.rule, longest = {DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366}[r.freq];
    // Years into a repeat without a COUNT: start a period or two before `from`, never past an occurrence (the longest
    // month and year), not at the first one.
    if (!r.count && !r.other && longest) step = Math.max(0, Math.floor((from - ev.length - ev.start.at) / (longest * DAY * r.interval)) - 1);
    for (var last = step + MAX_STEPS; step < last; step++) {
      var list = starts(ev, step);
      if (!list) return out;
      for (var i = 0; i < list.length; i++) {
        var at = list[i];
        if (at < ev.start.at) continue;
        if ((ev.rule.until && at > ev.rule.until) || (ev.rule.count && ++n > ev.rule.count) || at >= to) return out;
        add(at);
      }
    }
    return out;
  }

  /** All the feeds' events overlapping the next 60 days, in order of their start. */
  function expand(events, now) {
    var moved = {}, out = [], i;
    for (i = 0; i < events.length; i++) if (events[i].recurrence !== null) moved[events[i].uid + '|' + events[i].recurrence] = true;
    for (i = 0; i < events.length; i++) {
      if (!events[i].cancelled) out = out.concat(occurrences(events[i], now, now + AHEAD, events[i].recurrence !== null ? {} : moved));
    }
    return out.sort(function (a, b) { return a.at - b.at || (a.day ? -1 : 0) || (b.day ? 1 : 0); });
  }

  /** The calendar's own name (X-WR-CALNAME, which Google writes), or ''. */
  function calendarName(feed) {
    var all = lines(feed);
    for (var i = 0; i < all.length && all[i] !== 'BEGIN:VEVENT'; i++) {
      var m = /^X-WR-CALNAME(?:;[^:]*)?:(.*)$/.exec(all[i]);
      if (m) return text(m[1]).trim();
    }
    return '';
  }

  /** done(the feed's text, or null; the HTTP status, 0 without an answer). */
  function get(url, done) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.timeout = 30000;
    x.onloadend = function () {
      var body = x.status === 200 ? x.responseText : null;
      done(body !== null && body.indexOf('BEGIN:VCALENDAR') >= 0 ? body : null, x.status);
    };
    x.send();
  }

  // Each calendar's last answer, by its address: {events, name}. One that fails keeps its last events.
  var feeds = {}, seq = 0;

  function keep(url, feed) { feeds[url] = {events: parse(feed), name: calendarName(feed)}; }

  /** The events of the calendars in use (Home Settings, or calendar_urls), from their last answers. */
  function update() {
    var urls = Prefs.calendars(), events = [];
    for (var url in feeds) if (feeds.hasOwnProperty(url) && urls.indexOf(url) < 0) delete feeds[url];
    for (var i = 0; i < urls.length; i++) if (feeds[urls[i]]) events = events.concat(feeds[urls[i]].events);
    upcoming = expand(events, Date.now());
    for (var k = 0; k < listeners.length; k++) listeners[k]();
  }

  /** Reads every calendar again; the events change once all of them answered (or not). */
  function refresh() {
    var urls = Prefs.calendars(), left = urls.length, mine = ++seq;
    if (!left) { update(); return; }
    urls.forEach(function (url) {
      get(url, function (feed) {
        if (feed !== null) keep(url, feed);
        if (--left === 0 && mine === seq) update();   // a later refresh (the list changed) has the last word
      });
    });
  }

  /**
   * Reads an address typed in Home Settings before it's saved: done(null, the calendar's name), or done(error), with
   * error.notCalendar when something answered with no calendar there (a 404 for a mistyped secret address).
   */
  function check(url, done) {
    get(url, function (feed, status) {
      if (feed !== null) { keep(url, feed); done(null, feeds[url].name); return; }
      var err = new Error(status ? 'HTTP ' + status : 'no connection');
      err.notCalendar = status >= 200 && status < 500;
      done(err);
    });
  }

  refresh();
  setInterval(refresh, EVERY);

  return {
    /** The next `count` events not over yet (one going on now first). */
    next: function (count) {
      var now = Date.now(), out = [];
      for (var i = 0; i < upcoming.length && out.length < count; i++) if (upcoming[i].end > now) out.push(upcoming[i]);
      return out;
    },
    onChange: function (fn) { listeners.push(fn); },
    refresh: refresh,
    check: check,
    /** A calendar's own name, once it has answered ('' until then). */
    name: function (url) { return feeds[url] ? feeds[url].name : ''; },
    // For tests: the reading and the expansion, without the network.
    parse: parse,
    expand: expand
  };
})();
