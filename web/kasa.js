/*
 * Kasa lights on the home screen (kasa_user, kasa_password and lights in config.properties), through TP-Link's cloud,
 * the way the Kasa app reaches them from anywhere: a TV's web app can't speak their own protocol (TCP 9999), and the
 * lights may sit behind another router. Signs in once (the token is kept), finds the named lights, reads them every
 * 30 s, and switches one with set_relay_state (HS200 switches, HS220 dimmers and HS103 plugs alike). Lights named
 * "govee:<their name in the Govee Home app>" go through Govee's cloud instead, with the account's API key (govee_key).
 * ES5.
 */
var Kasa = (function () {
  'use strict';

  var CLOUD = 'https://wap.tplinkcloud.com', KEY = 'fmtv.kasa', EVERY = 30000, OFFLINE = -20571;
  var GOVEE = 'https://openapi.api.govee.com/router/api/v1';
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

  // "Living room light" shows as "Living room", "Tv light=TV plug" as "TV plug", "govee:TV plug" as "TV plug" (a
  // Govee one). on: true, false, or null while unknown (not read yet, offline).
  (config.lights || []).forEach(function (entry) {
    var parts = entry.split('='), name = parts[0].trim(), govee = /^govee:/i.test(name);
    if (govee) name = name.slice(6).trim();
    var label = (parts[1] || '').trim() || name.replace(/\s+light$/i, '');
    lights.push({name: name, label: label, govee: govee, id: '', url: '', sku: '', on: null, busy: false});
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
        for (var j = 0; !lights[i].govee && j < list.length; j++) {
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

  // MARK: Govee

  /** One call to Govee's cloud: a GET without a body, else a POST; done(its answer when it says success, or null). */
  function govee(path, body, done) {
    var x = new XMLHttpRequest();
    x.open(body ? 'POST' : 'GET', GOVEE + path, true);
    x.setRequestHeader('Govee-API-Key', config.goveeKey || '');
    if (body) x.setRequestHeader('Content-Type', 'application/json');
    x.timeout = 15000;
    x.onloadend = function () {
      var r = null;
      try { r = JSON.parse(x.responseText); } catch (e) {}
      done(r && r.code === 200 ? r : null);
    };
    x.send(body ? JSON.stringify(body) : null);
  }

  /** The Govee lights' devices and models, from the account's devices, by their names in the Govee Home app. */
  function goveeFind(done) {
    govee('/user/devices', null, function (r) {
      var list = (r && r.data) || [];
      for (var i = 0; i < lights.length; i++) {
        for (var j = 0; lights[i].govee && j < list.length; j++) {
          if ((list[j].deviceName || '').toLowerCase() !== lights[i].name.toLowerCase()) continue;
          lights[i].id = list[j].device;
          lights[i].sku = list[j].sku;
        }
      }
      done();
    });
  }

  function goveeAsk(light) {
    return {requestId: Date.now() + '-' + Math.floor(Math.random() * 1e6), payload: {sku: light.sku, device: light.id}};
  }

  /** A Govee light's state; null while Govee calls it offline (its state is then an old one) or can't be found. */
  function goveeRead(light, done, again) {
    if (!light.id) {
      if (again) { light.on = null; done(); return; }
      goveeFind(function () { goveeRead(light, done, true); });
      return;
    }
    govee('/device/state', goveeAsk(light), function (r) {
      var caps = (r && r.payload && r.payload.capabilities) || [], online = !!r, power = NaN;
      for (var i = 0; i < caps.length; i++) {
        var value = caps[i].state ? caps[i].state.value : null;
        if (caps[i].instance === 'online') online = online && value !== false;
        if (caps[i].instance === 'powerSwitch') power = Number(value);
      }
      light.on = online && (power === 0 || power === 1) ? power === 1 : null;
      done();
    });
  }

  function goveeSwitch(light, done) {
    var ask = goveeAsk(light);
    ask.payload.capability = {type: 'devices.capabilities.on_off', instance: 'powerSwitch', value: light.on ? 1 : 0};
    govee('/device/control', ask, function () { done(); });
  }

  // MARK: Both

  function read(light, done) {
    if (light.govee) { goveeRead(light, done); return; }
    pass(light, {system: {get_sysinfo: {}}}, function (data) {
      var info = data && data.system && data.system.get_sysinfo;
      light.on = info ? info.relay_state === 1 : null;
      // Dimmers (HS220) tell their brightness, 1 to 100, kept while they're off.
      if (info && typeof info.brightness === 'number') {
        light.dimmable = true;
        light.level = info.brightness;
      }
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
    function back() {
      read(light, function () {
        light.busy = false;
        changed();
      });
    }
    // Govee answers the switch before its state has it: read back a moment later.
    if (light.govee) goveeSwitch(light, function () { setTimeout(back, 1500); });
    else pass(light, {system: {set_relay_state: {state: light.on ? 1 : 0}}}, back);
  }

  /**
   * Sets dimmer i to `level` (1 to 100) and on: shown at once, sent when the presses stop (0.4 s, so a held arrow sends
   * one level, not ten), then read back. A level asked for meanwhile wins over what the read says.
   */
  function dim(i, level) {
    var light = lights[i];
    if (!light || !light.dimmable) return;
    var seq = light.dimSeq = (light.dimSeq || 0) + 1;
    light.level = light.wanted = level;
    light.on = true;
    light.busy = true;
    changed();
    clearTimeout(light.dimTimer);
    light.dimTimer = setTimeout(function () {
      pass(light, {system: {set_relay_state: {state: 1}}, 'smartlife.iot.dimmer': {set_brightness: {brightness: level}}}, function () {
        read(light, function () {
          if (seq !== light.dimSeq) { light.level = light.wanted; light.on = true; return; }   // a newer one is on its way
          light.busy = false;
          changed();
        });
      });
    }, 400);
  }

  if (lights.length && (config.kasaUser && config.kasaPassword || config.goveeKey)) {
    refresh();
    setInterval(refresh, EVERY);
  }

  return {lights: lights, toggle: toggle, dim: dim, refresh: refresh, onChange: function (fn) { listeners.push(fn); }};
})();
