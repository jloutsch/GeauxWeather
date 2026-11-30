// Run: npm test  (node --test tests/*.test.js)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'www', 'js', 'cache.js'), 'utf8');
const sandbox = { window: {}, localStorage: { getItem: () => null, setItem: () => {} } };
vm.runInNewContext(SRC, sandbox);
const C = sandbox.window.PureSkyCache;

const HOUR = 3600000;
const T0 = 1700000000000;

function cached() {
  return {
    loc: { lat: 30.45, lon: -91.19, label: 'Baton Rouge' },
    units: 'imperial',
    at: T0,
    data: {
      current: { temperature_2m: 61.2, apparent_temperature: 59, weather_code: 0, is_day: 0, uv_index: 0, wind_speed_10m: 4 },
      air_quality: { us_aqi: 40, european_aqi: 20 },
      daily: { temperature_2m_max: [80] },
    },
  };
}

function snapshot(over) {
  return Object.assign(
    { label: 'Baton Rouge', temp: '78°', weatherCode: 3, isDay: 1, uv: 6.4, aqi: 55, units: 'imperial', updatedAt: T0 + 3 * HOUR },
    over
  );
}

test('a newer widget snapshot replaces the cached "now"', () => {
  const src = cached();
  const out = C.withWidgetSnapshot(src, JSON.stringify(snapshot()), 'imperial');
  assert.equal(out.at, T0 + 3 * HOUR);
  assert.equal(out.data.current.temperature_2m, 78);
  assert.equal(out.data.current.weather_code, 3);
  assert.equal(out.data.current.is_day, 1);
  assert.equal(out.data.current.uv_index, 6.4);
  assert.equal(out.data.air_quality.us_aqi, 55);
  assert.equal(out.data.air_quality.european_aqi, 20);
  assert.equal(out.data.current.apparent_temperature, null); // the snapshot has no feels-like
  assert.equal(out.data.current.wind_speed_10m, 4); // the rest stays from the cache
  assert.equal(out.data.daily, src.data.daily);
  assert.equal(out.data.fromWidget, true); // Today dims the tiles still from the cache
  assert.equal(src.data.fromWidget, undefined);
  assert.equal(src.data.current.temperature_2m, 61.2); // the cached forecast is not modified
  assert.equal(src.data.air_quality.us_aqi, 40);
});

test('where the cache has an EPA reading, the widget AQI replaces it', () => {
  const src = cached();
  src.data.air_quality.epa_aqi = 30;
  const out = C.withWidgetSnapshot(src, snapshot(), 'imperial');
  assert.equal(out.data.air_quality.epa_aqi, 55);
  assert.equal(out.data.air_quality.us_aqi, 40);
  assert.equal(src.data.air_quality.epa_aqi, 30); // the cached forecast is not modified
});

test('metric snapshots fill the EU AQI, and negative temperatures parse', () => {
  const out = C.withWidgetSnapshot(cached(), snapshot({ temp: '-5°', units: 'metric' }), 'metric');
  assert.equal(out.data.current.temperature_2m, -5);
  assert.equal(out.data.air_quality.european_aqi, 55);
  assert.equal(out.data.air_quality.us_aqi, 40);
});

test('missing snapshot fields keep the cached values', () => {
  const out = C.withWidgetSnapshot(cached(), snapshot({ weatherCode: -1, isDay: undefined, uv: null, aqi: null }), 'imperial');
  assert.equal(out.data.current.temperature_2m, 78);
  assert.equal(out.data.current.weather_code, 0);
  assert.equal(out.data.current.is_day, 0);
  assert.equal(out.data.current.uv_index, 0);
  assert.equal(out.data.air_quality.us_aqi, 40);
});

test('the snapshot is ignored when it is not newer, or is for another place or unit', () => {
  const none = (snap, units) => assert.equal(C.withWidgetSnapshot(cached(), snap, units || 'imperial'), null);
  none(snapshot({ updatedAt: T0 - 500 })); // the app's own write, just before it cached the forecast
  none(snapshot({ updatedAt: T0 + 30000 }));
  none(snapshot({ label: 'New Orleans' }));
  none(snapshot({ units: 'metric' }));
  none(snapshot(), 'metric');
  none(snapshot({ temp: '—°' }));
  none(snapshot({ updatedAt: undefined }));
  none('not json');
  none(null);
  assert.equal(C.withWidgetSnapshot(null, snapshot(), 'imperial'), null);
});
