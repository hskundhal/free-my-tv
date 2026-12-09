/*
 * Two little birds (the LG branch's, blue and yellow) that wander over the shelf's apps: a while on top of one, then off
 * to another, never on the one with the focus (it grows into them: a bird there takes off) nor on top of each other.
 * When the shelf scrolls, a bird flies along with its app. They hop and tweet now and then. Every flight is at one pace
 * along an arc. Only transform and opacity animate: the flights are Web Animations, the hops, wings and notes CSS ones
 * (home.css). Without Web Animations (Tizen 2's WebKit), or on a slow TV (lite), they stay where they first land. ES5.
 */
var Birds = (function () {
  'use strict';

  var SPEED = 220;   // px a second, every flight
  // Their colors, and each one's own pace for hopping and tweeting (s), so they don't do it together.
  var KINDS = [
    {body: '#3BA7F0', belly: '#CDEBFF', wing: '#2384C9', hop: 3.1, tweet: 5.2, delay: -1.3},
    {body: '#FFC93C', belly: '#FFF3C2', wing: '#E0A21F', hop: 4.3, tweet: 6.7, delay: -4.1}
  ];
  var W = 40, H = 36;   // a bird's box; its feet at the middle of the bottom edge

  var birds = [], perches = null, live = null, still = false;

  function el(tag, cls, parent, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    if (parent) parent.appendChild(e);
    return e;
  }

  /** A round bird facing right: tail, body, belly, eye, beak and legs (the wing is its own element, to flap). */
  function art(k) {
    return '<svg viewBox="0 0 40 36" width="40" height="36" style="overflow:visible">' +
      '<path d="M9 19 L-3 14 L-1 25 Z" fill="' + k.wing + '"/>' +
      '<ellipse cx="20" cy="20" rx="14" ry="12" fill="' + k.body + '"/>' +
      '<ellipse cx="23" cy="24" rx="9" ry="7" fill="' + k.belly + '"/>' +
      '<circle cx="27" cy="15" r="3.3" fill="#FFF"/><circle cx="28" cy="15" r="1.8" fill="#111"/>' +
      '<path d="M33 16.5 L41 19 L33 21.5 Z" fill="#F7931E"/>' +
      '<path class="legs" d="M17 31 L16 36 M24 31 L25 36" stroke="#F7931E" stroke-width="1.8" stroke-linecap="round"/>' +
      '</svg>';
  }

  function wing(k) {
    return '<svg viewBox="0 0 20 12" width="18" height="11"><ellipse cx="10" cy="6" rx="10" ry="6" fill="' + k.wing + '"/></svg>';
  }

  /** The tweet: an eighth note, drawn (a "♪" in text needs a font that has it), outlined to show on light glass too. */
  var NOTE = '<svg viewBox="0 0 16 20" width="16" height="20"><g fill="#FFF" stroke="rgba(0,0,0,0.35)" stroke-width="0.8">' +
    '<ellipse cx="5" cy="15.5" rx="4.4" ry="3.2" transform="rotate(-20 5 15.5)"/>' +
    '<path d="M8.2 15 V2.5 H9.8 C10.3 5.5 14.6 6.2 13.6 11 C13.1 8.6 11.6 7.6 9.8 7.3 V15 Z"/></g></svg>';

  function move(b, to) {
    b.el.style.webkitTransform = b.el.style.transform = 'translate(' + to[0] + 'px, ' + to[1] + 'px)';
  }

  /** Where a bird is now, mid-flight too (the running animation's place), else where it rests. */
  function current(b) {
    var cs = getComputedStyle(b.el), m = /matrix\(([^)]+)\)/.exec(cs.transform || cs.webkitTransform || '');
    if (!m) return b.at;
    var v = m[1].split(',');
    return [parseFloat(v[4]), parseFloat(v[5])];
  }

  /**
   * One bird to `to` (its box's top left), from wherever it is, even mid-flight: up in an arc and down, the arc as 16
   * points placed by the distance along it, so the pace is the same all the way. done() once it has landed.
   */
  function fly(b, to, done) {
    if (!b.at || still) {   // the first place, or a TV that doesn't fly them: there at once
      if (b.flight) { b.flight.cancel(); b.flight = null; }
      move(b, to);
      b.el.style.visibility = '';
      b.at = to;
      if (done) done();
      return;
    }
    var from = current(b), dx = to[0] - from[0], dy = to[1] - from[1], dist = Math.sqrt(dx * dx + dy * dy);
    if (b.flight) { b.flight.cancel(); b.flight = null; }   // a flight under way gives way to this one, from where it was
    move(b, to);
    b.at = to;
    if (dist < 1) {
      b.el.className = 'bird';
      if (done) done();
      return;
    }
    var top = Math.min(from[1], to[1]), lift = Math.max(0, Math.min(24 + dist * 0.12, top));
    var cx = (from[0] + to[0]) / 2, cy = top - 2 * lift, pts = [], len = [0], k;
    for (k = 0; k <= 16; k++) {
      var t = k / 16, u = 1 - t;
      pts.push([u * u * from[0] + 2 * u * t * cx + t * t * to[0], u * u * from[1] + 2 * u * t * cy + t * t * to[1]]);
      if (k) {
        var ex = pts[k][0] - pts[k - 1][0], ey = pts[k][1] - pts[k - 1][1];
        len.push(len[k - 1] + Math.sqrt(ex * ex + ey * ey));
      }
    }
    var frames = [];
    for (k = 0; k <= 16; k++) frames.push({transform: 'translate(' + pts[k][0] + 'px, ' + pts[k][1] + 'px)', offset: len[k] / len[16]});
    b.dir.className = 'dir' + (dx < 0 ? ' left' : '');
    b.el.className = 'bird fly';
    var flight = b.flight = b.el.animate(frames, {duration: len[16] / SPEED * 1000, easing: 'linear', fill: 'backwards'});
    flight.onfinish = function () {
      if (b.flight !== flight) return;
      b.flight = null;
      b.el.className = 'bird';
      if (done) done();
    };
  }

  // MARK: - Wandering: a random app, a while there (4 to 9 s), then another

  /** Perch p ([x from, x to, y, key]) at fraction f of its length: where a bird's feet go. */
  function spot(p, f) { return {key: p[3], f: f, x: p[0] + f * (p[1] - p[0]), y: p[2]}; }

  /** A random spot for bird `b`, a bird's width at least from where the other sits or is going (a few tries). */
  function somewhere(b) {
    var list = perches(), to = null;
    for (var tries = 0; list.length && tries < 8; tries++) {
      to = spot(list[Math.floor(Math.random() * list.length)], Math.random());
      if (!crowded(b, to)) break;
    }
    return to;
  }

  function crowded(b, to) {
    for (var i = 0; i < birds.length; i++) {
      var o = birds[i].spot;
      if (birds[i] !== b && o && Math.abs(o.x - to.x) < W + 4 && Math.abs(o.y - to.y) < H) return true;
    }
    return false;
  }

  function land(b, s) {
    clearTimeout(b.timer);   // its next wander starts once it has landed
    b.spot = s;
    fly(b, [s.x - W / 2, s.y - H + 1], function () { if (!still) wander(b, 4000 + Math.random() * 5000); });
  }

  /** After `wait` ms, off to a new spot: not while the home screen is out of sight, nor before there are apps. */
  function wander(b, wait) {
    clearTimeout(b.timer);
    b.timer = setTimeout(function () {
      var to = live() ? somewhere(b) : null;
      if (to) land(b, to);
      else wander(b, 2000);
    }, wait);
  }

  // MARK: - The start, and the shelf's changes

  /**
   * layer: where they fly (in #home, so they move with it). where(): the perches, [x from, x to, y, key] in #home, the
   * top edges a bird may stand on. ok(): whether the home screen is in sight (else they wait).
   */
  function start(layer, where, ok) {
    perches = where;
    live = ok;
    still = typeof layer.animate !== 'function' || /\blite\b/.test(document.documentElement.className);
    birds = KINDS.map(function (k, i) {
      var b = el('div', 'bird', layer), dir = el('div', 'dir' + (i % 2 ? ' left' : ''), b), hop = el('div', 'hop', dir);
      b.style.visibility = 'hidden';   // until it has a place
      hop.style.webkitAnimationDuration = hop.style.animationDuration = k.hop + 's';
      hop.style.webkitAnimationDelay = hop.style.animationDelay = k.delay + 's';
      el('span', 'body', hop, art(k));
      el('span', 'wing', hop, wing(k));
      var note = el('span', 'note', b, NOTE);
      note.style.webkitAnimationDuration = note.style.animationDuration = k.tweet + 's';
      note.style.webkitAnimationDelay = note.style.animationDelay = (k.delay * 1.7) + 's';
      return {el: b, dir: dir, at: null, spot: null, timer: 0, flight: null};
    });
    birds.forEach(function (b, i) { wander(b, 600 + 1300 * i); });
  }

  /**
   * The shelf scrolled or changed, or the focus moved: a bird whose app has gone, or now has the focus, flies to
   * another; one whose app moved flies along with it.
   */
  function refresh() {
    if (!perches) return;
    var list = perches();
    birds.forEach(function (b) {
      if (!b.spot) return;
      var p = null;
      for (var i = 0; i < list.length; i++) if (list[i][3] === b.spot.key) p = list[i];
      if (!p) { wander(b, 0); return; }
      var s = spot(p, b.spot.f);
      if (Math.abs(s.x - b.spot.x) > 0.5 || Math.abs(s.y - b.spot.y) > 0.5) land(b, s);
    });
  }

  return {start: start, refresh: refresh};
})();
