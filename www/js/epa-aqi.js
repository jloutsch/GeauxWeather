/*
 * GeauxWeather
 * Copyright (C) 2026 TuneFriend / James
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * epa-aqi.js — measured US AQI from EPA AirNow monitors, shown instead of the Open-Meteo (CAMS) model
 * where a monitor is within 25 km. AirNow's key-free feed is one file per hour for every monitor
 * (about 1 MB, published about 80 minutes after the hour starts), so it is downloaded at most once
 * per file and the result is shared with the widget's background job (EpaAqi.java, same logic and the
 * same saved value). Anywhere else, and on any failure, the caller keeps the model value.
 */
(function (global) {
  'use strict';

  const BASE = 'https://files.airnowtech.org/airnow/';
  const KEY = 'geauxweather_epa'; // { stamp, lat, lon, aqi, monitors, at } — also read and written by EpaAqi.java
  const MAX_KM = 25;
  const HOUR = 3600 * 1000;
  const POLLUTANTS = ['OZONE_AQI', 'PM10_AQI', 'PM25_AQI', 'NO2_AQI'];

  /** One line of the file: every field is quoted, and site names can contain commas. */
  function fields(line) {
    const out = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') quoted = !quoted;
      else if (ch === ',' && !quoted) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out;
  }

  function km(lat1, lon1, lat2, lon2) {
    const rad = Math.PI / 180;
    const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
    const y = (lat2 - lat1) * rad;
    return 6371 * Math.sqrt(x * x + y * y);
  }

  /**
   * Monitors measure different pollutants, so each pollutant is read from the nearest monitor within
   * 25 km that reports it; the AQI is the highest of those (how the AQI is defined).
   * @returns {{ aqi: number|null, monitors: number }} monitors = active ones within 25 km
   */
  function scan(text, lat, lon) {
    const lines = String(text || '').split(/\r?\n/);
    const head = fields(lines[0] || '');
    const iLat = head.indexOf('Latitude');
    const iLon = head.indexOf('Longitude');
    const iStatus = head.indexOf('Status');
    const cols = POLLUTANTS.map((p) => head.indexOf(p));
    if (iLat < 0 || iLon < 0 || cols.indexOf(-1) >= 0) return { aqi: null, monitors: 0 };

    const nearest = cols.map(() => ({ km: Infinity, aqi: null }));
    let monitors = 0;
    for (let n = 1; n < lines.length; n++) {
      if (!lines[n]) continue;
      const f = fields(lines[n]);
      const d = km(lat, lon, Number(f[iLat]), Number(f[iLon]));
      if (!(d <= MAX_KM)) continue; // also skips rows whose position does not parse
      if (f[iStatus] === 'Active') monitors++;
      cols.forEach(function (c, p) {
        const v = f[c] === '' || f[c] == null ? NaN : Number(f[c]);
        if (!isNaN(v) && d < nearest[p].km) nearest[p] = { km: d, aqi: v };
      });
    }
    let aqi = null;
    nearest.forEach(function (x) {
      if (x.aqi != null && (aqi == null || x.aqi > aqi)) aqi = x.aqi;
    });
    return { aqi: aqi, monitors: monitors };
  }

  function pickAqi(text, lat, lon) {
    return scan(text, lat, lon).aqi;
  }

  /** North America, where AirNow's monitors are; elsewhere the file is never downloaded. */
  function inRegion(lat, lon) {
    return lat >= 7 && lat <= 84 && lon >= -170 && lon <= -50;
  }

  /** "2026112220" for the UTC hour that started hoursBack hours before the current one. */
  function fileStamp(nowMs, hoursBack) {
    return new Date(nowMs - hoursBack * HOUR).toISOString().slice(0, 13).replace(/[-T]/g, '');
  }

  function fileUrl(stamp) {
    return BASE + stamp.slice(0, 4) + '/' + stamp.slice(0, 8) + '/HourlyAQObs_' + stamp + '.dat';
  }

  /** The saved result: CapacitorStorage in the app (the widget job shares it), localStorage on the web. */
  const defaultStore = {
    get: async function () {
      const prefs = global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.Preferences;
      const native = prefs && global.Capacitor.isNativePlatform && global.Capacitor.isNativePlatform();
      const raw = native ? (await prefs.get({ key: KEY })).value : global.localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : null;
    },
    set: async function (value) {
      const prefs = global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.Preferences;
      const native = prefs && global.Capacitor.isNativePlatform && global.Capacitor.isNativePlatform();
      if (native) await prefs.set({ key: KEY, value: JSON.stringify(value) });
      else global.localStorage.setItem(KEY, JSON.stringify(value));
    },
  };

  /**
   * The measured AQI for this place, or null when there is none to show (outside North America, no
   * monitor within 25 km, or the download failed and the last reading is over 3 hours old).
   * @param {{ now?: number, fetch?: Function, store?: { get: Function, set: Function } }} [opts] for tests
   */
  async function current(lat, lon, opts) {
    opts = opts || {};
    if (!inRegion(lat, lon)) return null;
    const now = opts.now != null ? opts.now : Date.now();
    const doFetch = opts.fetch || global.fetch;
    const store = opts.store || defaultStore;

    let saved = null;
    try {
      saved = await store.get();
    } catch (e) {
      saved = null;
    }
    // Same place as the saved result (to about 1 km)?
    if (!saved || Math.abs(saved.lat - lat) > 0.01 || Math.abs(saved.lon - lon) > 0.01) saved = null;
    // No monitor here: look again tomorrow rather than download 1 MB an hour to learn the same
    if (saved && saved.monitors === 0 && now - saved.at < 24 * HOUR) return null;

    try {
      // The file for the hour before this one appears about 20 minutes into the hour; until then, the one before
      for (let back = 1; back <= 2; back++) {
        const stamp = fileStamp(now, back);
        if (saved && saved.stamp === stamp) return saved.aqi;
        // no-store: the 1 MB file is read once here; the WebView's disk cache would otherwise keep a copy
        const res = await doFetch(fileUrl(stamp), { cache: 'no-store' });
        if (res.status === 404) continue;
        if (!res.ok) break;
        const found = scan(await res.text(), lat, lon);
        await store.set({ stamp: stamp, lat: lat, lon: lon, aqi: found.aqi, monitors: found.monitors, at: now });
        return found.aqi;
      }
    } catch (e) {
      // offline or blocked: fall through to the last reading
    }
    return saved && saved.stamp >= fileStamp(now, 3) ? saved.aqi : null;
  }

  /**
   * Adds air_quality.epa_aqi to a forecast when a measured reading exists. Only for imperial units: EPA
   * publishes the US AQI, and metric shows the European one. Waits a few seconds at most, so a slow
   * download cannot hold up the forecast; it still finishes in the background for the next load.
   */
  async function attach(loc, data, units, opts) {
    if (units === 'metric' || !loc || !data) return;
    opts = opts || {};
    let timer;
    const limit = new Promise(function (resolve) {
      timer = setTimeout(resolve, opts.timeoutMs || 4000, null);
    });
    try {
      const aqi = await Promise.race([current(loc.lat, loc.lon, opts), limit]);
      if (aqi != null) (data.air_quality = data.air_quality || {}).epa_aqi = aqi;
    } catch (e) {
      // keep the model value
    } finally {
      clearTimeout(timer);
    }
  }

  global.GeauxEpa = {
    pickAqi: pickAqi,
    inRegion: inRegion,
    fileStamp: fileStamp,
    current: current,
    attach: attach,
  };
})(window);
