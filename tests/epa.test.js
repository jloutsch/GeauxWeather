// Run: npm test  (node --test tests/*.test.js)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadEpa() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'www', 'js', 'epa-aqi.js'), 'utf8');
  const sandbox = { window: {}, setTimeout, clearTimeout };
  vm.runInNewContext(src, sandbox);
  return sandbox.window.GeauxEpa;
}

const E = loadEpa();
// A cut of the real file for 2026-11-22 19:00 UTC: Boston-area monitors plus a few from elsewhere
const SAMPLE = fs.readFileSync(path.join(__dirname, 'fixtures', 'epa-hourly-sample.dat'), 'utf8');
const STONEHAM = [42.48, -71.1];
const HOUR = 3600 * 1000;
const NOW = Date.UTC(2026, 10, 22, 21, 30); // the 20:00 file is out, the 21:00 one is not

// ----- choosing the reading -----

test('each pollutant comes from its nearest monitor, and the highest of those is the AQI', () => {
  // Saugus (9.9 km): PM2.5 51, PM10 14. Lynn (10.5 km): ozone 22, NO2 7. Farther monitors read higher
  // PM2.5 (Chelsea 56, Kenmore 58) and must not win.
  assert.equal(E.pickAqi(SAMPLE, STONEHAM[0], STONEHAM[1]), 51);
});

test('a pollutant the nearest monitor does not measure is taken from the next one', () => {
  // Chelmsford - EPA (here) measures ozone only (25); Manning Rd, 4.7 km away, has PM2.5 35
  assert.equal(E.pickAqi(SAMPLE, 42.6267, -71.3622), 35);
});

test('monitors farther than 25 km are ignored', () => {
  assert.equal(E.pickAqi(SAMPLE, 36.1336, -95.7636), 17); // at Lynn Lane, Oklahoma
  assert.equal(E.pickAqi(SAMPLE, 36.1336 + 0.3, -95.7636), null); // 33 km north of it
  assert.equal(E.pickAqi(SAMPLE, 45, -100), null);
});

test('a monitor with no readings gives nothing, and a comma in its name does not shift the columns', () => {
  assert.equal(E.pickAqi(SAMPLE, 40.882198, -106.306107), null); // "Walden, CO", inactive
});

test('Windows line endings, as the real file has, read the same', () => {
  assert.equal(E.pickAqi(SAMPLE.replace(/\n/g, '\r\n'), STONEHAM[0], STONEHAM[1]), 51);
});

test('text that is not the EPA file gives nothing instead of failing', () => {
  assert.equal(E.pickAqi('<html><body>Service unavailable</body></html>', STONEHAM[0], STONEHAM[1]), null);
  assert.equal(E.pickAqi('', STONEHAM[0], STONEHAM[1]), null);
});

// ----- where and which file -----

test('only North America is covered', () => {
  assert.equal(E.inRegion(42.48, -71.1), true); // Boston area
  assert.equal(E.inRegion(21.3, -157.86), true); // Honolulu
  assert.equal(E.inRegion(61.2, -149.9), true); // Anchorage
  assert.equal(E.inRegion(51.5, -0.13), false); // London
  assert.equal(E.inRegion(-33.87, 151.2), false); // Sydney
});

test('files are named by UTC hour', () => {
  assert.equal(E.fileStamp(NOW, 1), '2026112220');
  assert.equal(E.fileStamp(Date.UTC(2026, 10, 23, 0, 10), 1), '2026112223'); // back across midnight
  assert.equal(E.fileStamp(Date.UTC(2027, 0, 1, 0, 10), 2), '2026123122'); // and across the year
});

// ----- downloading at most once an hour -----

/** A server holding the given file stamps; records every request. */
function server(stamps, body) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(url);
    assert.equal(init && init.cache, 'no-store', 'the file must not be kept in the WebView cache');
    const stamp = /HourlyAQObs_(\d{10})\.dat$/.exec(url)[1];
    assert.ok(url.includes('/airnow/' + stamp.slice(0, 4) + '/' + stamp.slice(0, 8) + '/'), url);
    if (!stamps.includes(stamp)) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => body || SAMPLE };
  };
  return { fetch, calls };
}

function memoryStore(initial) {
  let value = initial || null;
  return { get: async () => value, set: async (v) => { value = v; }, peek: () => value };
}

test('the newest file is downloaded once, then reused until the next one is out', async () => {
  const s = server(['2026112220']);
  const store = memoryStore();
  assert.equal(await E.current(STONEHAM[0], STONEHAM[1], { now: NOW, fetch: s.fetch, store }), 51);
  assert.equal(s.calls.length, 1);
  assert.equal(await E.current(STONEHAM[0], STONEHAM[1], { now: NOW + 20 * 60000, fetch: s.fetch, store }), 51);
  assert.equal(s.calls.length, 1); // same hour, same place: no request at all
});

test('before this hour\'s file is published, the previous one is used', async () => {
  const s = server(['2026112219']);
  const store = memoryStore();
  assert.equal(await E.current(STONEHAM[0], STONEHAM[1], { now: NOW, fetch: s.fetch, store }), 51);
  assert.equal(s.calls.length, 2); // a 404 for the 20:00 file, then the 19:00 file
  assert.equal(await E.current(STONEHAM[0], STONEHAM[1], { now: NOW + 60000, fetch: s.fetch, store }), 51);
  assert.equal(s.calls.length, 3); // asks again for 20:00, but does not download 19:00 twice
});

test('a different place is looked up afresh', async () => {
  const s = server(['2026112220']);
  const store = memoryStore();
  await E.current(STONEHAM[0], STONEHAM[1], { now: NOW, fetch: s.fetch, store });
  assert.equal(await E.current(42.6267, -71.3622, { now: NOW, fetch: s.fetch, store }), 35);
  assert.equal(s.calls.length, 2);
});

test('outside North America nothing is downloaded', async () => {
  const s = server(['2026112220']);
  assert.equal(await E.current(51.5, -0.13, { now: NOW, fetch: s.fetch, store: memoryStore() }), null);
  assert.equal(s.calls.length, 0);
});

test('where no monitor is within 25 km, the file is not downloaded again for a day', async () => {
  const s = server(['2026112220', '2026112221', '2026112320']);
  const store = memoryStore();
  assert.equal(await E.current(45, -100, { now: NOW, fetch: s.fetch, store }), null);
  assert.equal(s.calls.length, 1);
  assert.equal(await E.current(45, -100, { now: NOW + HOUR, fetch: s.fetch, store }), null);
  assert.equal(s.calls.length, 1);
  await E.current(45, -100, { now: NOW + 24 * HOUR, fetch: s.fetch, store });
  assert.equal(s.calls.length, 2); // a monitor may have been added
});

test('a monitor that is nearby but silent this hour is asked about again next hour', async () => {
  // Rangely, CO is active but has no readings in this file: no AQI now, but worth another look
  const s = server(['2026112220', '2026112221']);
  const store = memoryStore();
  assert.equal(await E.current(40.086941, -108.761002, { now: NOW, fetch: s.fetch, store }), null);
  await E.current(40.086941, -108.761002, { now: NOW + HOUR, fetch: s.fetch, store });
  assert.equal(s.calls.length, 2);
});

test('an inactive monitor does not count as one being nearby', async () => {
  const s = server(['2026112220', '2026112221']);
  const store = memoryStore();
  await E.current(40.882198, -106.306107, { now: NOW, fetch: s.fetch, store }); // "Walden, CO", inactive
  await E.current(40.882198, -106.306107, { now: NOW + HOUR, fetch: s.fetch, store });
  assert.equal(s.calls.length, 1);
});

test('when the download fails, the last reading is kept for up to 3 hours', async () => {
  const store = memoryStore();
  await E.current(STONEHAM[0], STONEHAM[1], { now: NOW, fetch: server(['2026112220']).fetch, store });
  const offline = async () => { throw new Error('offline'); };
  assert.equal(await E.current(STONEHAM[0], STONEHAM[1], { now: NOW + 2 * HOUR, fetch: offline, store }), 51);
  assert.equal(await E.current(STONEHAM[0], STONEHAM[1], { now: NOW + 4 * HOUR, fetch: offline, store }), null);
});

test('a server error gives nothing rather than a wrong number', async () => {
  const broken = async () => ({ ok: false, status: 500, text: async () => 'error' });
  assert.equal(await E.current(STONEHAM[0], STONEHAM[1], { now: NOW, fetch: broken, store: memoryStore() }), null);
});

// ----- putting it on the forecast -----

test('with imperial units the EPA reading is attached beside the model values', async () => {
  const data = { air_quality: { us_aqi: 66, european_aqi: 40 } };
  await E.attach({ lat: STONEHAM[0], lon: STONEHAM[1] }, data, 'imperial',
    { now: NOW, fetch: server(['2026112220']).fetch, store: memoryStore() });
  assert.equal(data.air_quality.epa_aqi, 51);
  assert.equal(data.air_quality.us_aqi, 66); // the model value stays for the fallback
});

test('with metric units (European AQI shown) the EPA file is not downloaded', async () => {
  const s = server(['2026112220']);
  const data = { air_quality: { us_aqi: 66, european_aqi: 40 } };
  await E.attach({ lat: STONEHAM[0], lon: STONEHAM[1] }, data, 'metric', { now: NOW, fetch: s.fetch, store: memoryStore() });
  assert.equal(data.air_quality.epa_aqi, undefined);
  assert.equal(s.calls.length, 0);
});

test('the EPA reading shows even when the model\'s air quality failed to load', async () => {
  const data = { air_quality: null };
  await E.attach({ lat: STONEHAM[0], lon: STONEHAM[1] }, data, 'imperial',
    { now: NOW, fetch: server(['2026112220']).fetch, store: memoryStore() });
  assert.equal(data.air_quality.epa_aqi, 51);
});

test('a slow download does not hold up the forecast', async () => {
  const never = () => new Promise(() => {});
  const data = { air_quality: { us_aqi: 66 } };
  await E.attach({ lat: STONEHAM[0], lon: STONEHAM[1] }, data, 'imperial',
    { now: NOW, fetch: never, store: memoryStore(), timeoutMs: 20 });
  assert.equal(data.air_quality.epa_aqi, undefined);
});
