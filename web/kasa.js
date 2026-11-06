/*
 * Kasa lights on the home screen (kasa_user, kasa_password and lights in config.properties), through TP-Link's cloud,
 * the way the Kasa app reaches them from anywhere: a TV's web app can't speak their own protocol (TCP 9999), and the
 * lights may sit behind another router. Signs in once (the token is kept), finds the named lights, reads them every
 * 30 s, and switches one with set_relay_state (HS200 switches, HS220 dimmers and HS103 plugs alike). ES5.
 */
var Kasa = (function () {
  'use strict';

  var CLOUD = 'https://wap.tplinkcloud.com', KEY = 'fmtv.kasa', EVERY = 30000, OFFLINE = -20571;
  var config = window.CONFIG || {}, lights = [], listeners = [], token = '', uuid = '';
  try {
    var kept = JSON.parse(localStorage.getItem(KEY)) || {};
    token = kept.token || '';
    uuid = kept.uuid || '';
  } catch (e) {}
  if (!uuid) {
    uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    });
  }

  function keep() {
    try { localStorage.setItem(KEY, JSON.stringify({token: token, uuid: uuid})); } catch (e) {}
  }

  // "Living room light" shows as "Living room", "Tv light=TV plug" as "TV plug". on: true, false, or null while
  // unknown (not read yet, offline).
  (config.lights || []).forEach(function (entry) {
    var parts = entry.split('='), name = parts[0].trim(), label = (parts[1] || '').trim() || name.replace(/\s+light$/i, '');
    lights.push({name: name, label: label, id: '', url: '', on: null, busy: false});
  });

  function post(url, body, done) {
    var x = new XMLHttpRequest();
    x.open('POST', url, true);
    x.setRequestHeader('Content-Type', 'application/json');
    x.timeout = 15000;
    x.onloadend = function () {
      var r = null;
      try { r = JSON.parse(x.responseText); } catch (e) {}
      done(r);
    };
    x.send(JSON.stringify(body));
  }

  /** The lights' device ids and servers, from the account's device list; done(ok). */
  function find(done, signedIn) {
    post(CLOUD + '?token=' + token, {method: 'getDeviceList'}, function (r) {
      if (!r || r.error_code !== 0) {
        // The cloud refused the kept token ("Token expired", -20651): signs in again, once.
        if (r && !signedIn) signIn(done); else done(false);
        return;
      }
      var list = r.result.deviceList || [];
      for (var i = 0; i < lights.length; i++) {
        for (var j = 0; j < list.length; j++) {
          if ((list[j].alias || '').toLowerCase() !== lights[i].name.toLowerCase()) continue;
          lights[i].id = list[j].deviceId;
          lights[i].url = list[j].appServerUrl;
        }
      }
      done(true);
    });
  }

  function signIn(done) {
    post(CLOUD, {method: 'login', params: {appType: 'Kasa_Android', cloudUserName: config.kasaUser,
      cloudPassword: config.kasaPassword, terminalUUID: uuid}}, function (r) {
      if (!r || r.error_code !== 0) { done(false); return; }
      token = r.result.token;
      keep();
      find(done, true);
    });
  }

  /** Sends one light a command and gives its answer (or null); signs in again once when the token has run out. */
  function pass(light, request, done, again) {
    if (!token || !light.id) {
      if (again) { done(null); return; }
      (token ? find : signIn)(function (ok) { if (ok) pass(light, request, done, true); else done(null); });
      return;
    }
    post(light.url + '?token=' + token, {method: 'passthrough', params: {deviceId: light.id, requestData: JSON.stringify(request)}}, function (r) {
      if (r && r.error_code === 0) {
        var data = null;
        try { data = JSON.parse(r.result.responseData); } catch (e) {}
        done(data);
      } else if (!again && r && r.error_code !== OFFLINE) {
        signIn(function (ok) { if (ok) pass(light, request, done, true); else done(null); });
      } else {
        done(null);
      }
    });
  }

  function read(light, done) {
    pass(light, {system: {get_sysinfo: {}}}, function (data) {
      var info = data && data.system && data.system.get_sysinfo;
      light.on = info ? info.relay_state === 1 : null;
      done();
    });
  }

  function changed() {
    for (var i = 0; i < listeners.length; i++) listeners[i]();
  }

  /** Reads the lights one after another (the first may have to sign in), then tells the screen. */
  function refresh() {
    (function next(i) {
      if (i >= lights.length) { changed(); return; }
      if (lights[i].busy) { next(i + 1); return; }
      read(lights[i], function () { next(i + 1); });
    })(0);
  }

  /** Switches light i over: shown at once, then read back, so the screen ends up showing what it really is. */
  function toggle(i) {
    var light = lights[i];
    if (!light || light.busy) return;
    light.busy = true;
    light.on = !light.on;
    changed();
    pass(light, {system: {set_relay_state: {state: light.on ? 1 : 0}}}, function () {
      read(light, function () {
        light.busy = false;
        changed();
      });
    });
  }

  if (lights.length && config.kasaUser && config.kasaPassword) {
    refresh();
    setInterval(refresh, EVERY);
  }

  return {lights: lights, toggle: toggle, refresh: refresh, onChange: function (fn) { listeners.push(fn); }};
})();
