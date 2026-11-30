/**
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
 * cache.js — offline last-known forecast + location
 * localStorage now; Capacitor Preferences when native
 */
(function (global) {
  const FORECAST_KEY = 'geauxweather_last_forecast';
  const LOC_KEY = 'geauxweather_location';
  const MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6h still "useful"

  function readRaw(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function writeRaw(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch (_) {}
  }

  function saveForecast(loc, data, units) {
    const payload = {
      loc: loc,
      data: data,
      units: units,
      at: Date.now(),
    };
    writeRaw(FORECAST_KEY, JSON.stringify(payload));
    return payload;
  }

  function loadForecast() {
    const raw = readRaw(FORECAST_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.data) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function ageLabel(at) {
    if (!at) return '';
    const mins = Math.round((Date.now() - at) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    return Math.round(hrs / 24) + 'd ago';
  }

  function isStale(at) {
    if (!at) return true;
    return Date.now() - at > MAX_AGE_MS;
  }

  /** The app's own snapshot is written just before its forecast is cached; the background job's is later. */
  const WIDGET_NEWER_MS = 60 * 1000;

  /**
   * The widget's background job downloads "now" every 30 minutes, while the cached forecast is as old as
   * the app's last load. When the widget snapshot (JSON string or object) is the newer of the two, returns
   * the cached forecast with the snapshot's temperature, condition, UV and AQI laid over it, so the app
   * opens on the numbers the widget showed. Feels-like is cleared: the snapshot has none.
   * @returns {{data: object, at: number}|null} null when the snapshot is older, for another place or unit
   */
  function withWidgetSnapshot(cached, snapshot, units) {
    if (!cached || !cached.data || !cached.data.current || !snapshot) return null;
    let s = snapshot;
    if (typeof s === 'string') {
      try {
        s = JSON.parse(s);
      } catch (_) {
        return null;
      }
    }
    const temp = s ? parseInt(s.temp, 10) : NaN;
    if (!isFinite(temp) || !s.updatedAt) return null;
    if (s.updatedAt - (cached.at || 0) < WIDGET_NEWER_MS) return null;
    if (s.units !== units) return null;
    if (!cached.loc || !cached.loc.label || s.label !== cached.loc.label) return null;

    const current = Object.assign({}, cached.data.current, {
      temperature_2m: temp,
      apparent_temperature: null,
    });
    if (s.weatherCode != null && s.weatherCode >= 0) current.weather_code = s.weatherCode;
    if (s.isDay === 0 || s.isDay === 1) current.is_day = s.isDay;
    if (s.uv != null) current.uv_index = s.uv;
    // fromWidget: Today dims the tiles still from the older forecast (wind, humidity, ...) until a download lands
    const data = Object.assign({}, cached.data, { current: current, fromWidget: true });
    if (s.aqi != null && cached.data.air_quality) {
      data.air_quality = Object.assign({}, cached.data.air_quality);
      // Where the forecast had an EPA monitor reading, the widget's AQI replaces that: Today shows it first
      const usField = cached.data.air_quality.epa_aqi != null ? 'epa_aqi' : 'us_aqi';
      data.air_quality[units !== 'metric' ? usField : 'european_aqi'] = s.aqi;
    }
    return { data: data, at: s.updatedAt };
  }

  global.PureSkyCache = {
    withWidgetSnapshot: withWidgetSnapshot,
    saveForecast: saveForecast,
    loadForecast: loadForecast,
    ageLabel: ageLabel,
    isStale: isStale,
    MAX_AGE_MS: MAX_AGE_MS,
  };
})(window);
