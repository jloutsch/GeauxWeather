package com.geauxweather.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.List;
import java.util.TimeZone;

/** Mirrors tests/epa.test.js: EpaAqi.java and www/js/epa-aqi.js must choose the same reading. */
public class EpaAqiTest {
    private static final double[] STONEHAM = {42.48, -71.1};
    private static final long HOUR = 3600 * 1000L;
    private static final long NOW = utc(2026, 11, 22, 21, 30); // the 20:00 file is out, the 21:00 one is not

    private static long utc(int y, int month, int d, int h, int min) {
        Calendar c = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        c.clear();
        c.set(y, month - 1, d, h, min);
        return c.getTimeInMillis();
    }

    /** A cut of the real file for 2026-11-22 19:00 UTC, shared with the web tests. */
    private static String sample() throws IOException {
        return new String(Files.readAllBytes(Paths.get("../../tests/fixtures/epa-hourly-sample.dat")), StandardCharsets.UTF_8);
    }

    private static double pick(String text, double lat, double lon) throws IOException {
        return EpaAqi.scan(new BufferedReader(new StringReader(text)), lat, lon).aqi;
    }

    /** A server holding the given file stamps; records every request. */
    private static final class Server implements EpaAqi.Source {
        final List<String> have;
        final List<String> calls = new ArrayList<>();
        boolean offline;

        Server(String... stamps) {
            have = Arrays.asList(stamps);
        }

        @Override
        public BufferedReader open(String url) throws IOException {
            calls.add(url);
            if (offline) throw new IOException("offline");
            String stamp = url.substring(url.length() - 14, url.length() - 4);
            assertTrue(url, url.contains("/airnow/" + stamp.substring(0, 4) + "/" + stamp.substring(0, 8) + "/HourlyAQObs_"));
            return have.contains(stamp) ? new BufferedReader(new StringReader(sample())) : null;
        }
    }

    // ----- choosing the reading -----

    @Test
    public void eachPollutantComesFromItsNearestMonitorAndTheHighestWins() throws IOException {
        // Saugus (9.9 km): PM2.5 51, PM10 14. Lynn (10.5 km): ozone 22, NO2 7. Farther monitors read higher PM2.5.
        assertEquals(51, pick(sample(), STONEHAM[0], STONEHAM[1]), 0);
    }

    @Test
    public void aPollutantTheNearestMonitorLacksComesFromTheNextOne() throws IOException {
        assertEquals(35, pick(sample(), 42.6267, -71.3622), 0); // ozone-only monitor here; PM2.5 35 is 4.7 km away
    }

    @Test
    public void monitorsFartherThan25KmAreIgnored() throws IOException {
        assertEquals(17, pick(sample(), 36.1336, -95.7636), 0);
        assertTrue(Double.isNaN(pick(sample(), 36.1336 + 0.3, -95.7636)));
        assertTrue(Double.isNaN(pick(sample(), 45, -100)));
    }

    @Test
    public void aSilentMonitorGivesNothingAndACommaInItsNameDoesNotShiftColumns() throws IOException {
        EpaAqi.Scan walden = EpaAqi.scan(new BufferedReader(new StringReader(sample())), 40.882198, -106.306107);
        assertTrue(Double.isNaN(walden.aqi));
        assertEquals(0, walden.monitors); // "Walden, CO" is inactive
        EpaAqi.Scan rangely = EpaAqi.scan(new BufferedReader(new StringReader(sample())), 40.086941, -108.761002);
        assertTrue(Double.isNaN(rangely.aqi));
        assertEquals(1, rangely.monitors); // "Rangely, CO" is active, with no readings this hour
    }

    @Test
    public void windowsLineEndingsReadTheSame() throws IOException {
        assertEquals(51, pick(sample().replace("\n", "\r\n"), STONEHAM[0], STONEHAM[1]), 0);
    }

    @Test
    public void textThatIsNotTheEpaFileGivesNothing() throws IOException {
        assertTrue(Double.isNaN(pick("<html><body>Service unavailable</body></html>", STONEHAM[0], STONEHAM[1])));
        assertTrue(Double.isNaN(pick("", STONEHAM[0], STONEHAM[1])));
    }

    // ----- where and which file -----

    @Test
    public void onlyNorthAmericaIsCovered() {
        assertTrue(EpaAqi.inRegion(42.48, -71.1));
        assertTrue(EpaAqi.inRegion(21.3, -157.86)); // Honolulu
        assertTrue(EpaAqi.inRegion(61.2, -149.9)); // Anchorage
        assertFalse(EpaAqi.inRegion(51.5, -0.13)); // London
        assertFalse(EpaAqi.inRegion(-33.87, 151.2)); // Sydney
    }

    @Test
    public void filesAreNamedByUtcHour() {
        assertEquals("2026112220", EpaAqi.fileStamp(NOW, 1));
        assertEquals("2026112223", EpaAqi.fileStamp(utc(2026, 11, 23, 0, 10), 1));
        assertEquals("2026123122", EpaAqi.fileStamp(utc(2027, 1, 1, 0, 10), 2));
    }

    // ----- downloading at most once an hour -----

    @Test
    public void theNewestFileIsDownloadedOnceThenReused() {
        Server s = new Server("2026112220");
        EpaAqi.Result first = EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW, null, s);
        assertEquals(51, first.aqi, 0);
        assertEquals(1, s.calls.size());
        EpaAqi.Result again = EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW + 20 * 60000, first.save, s);
        assertEquals(51, again.aqi, 0);
        assertEquals(1, s.calls.size());
        assertNull(again.save); // nothing new to store
    }

    @Test
    public void beforeThisHoursFileIsPublishedThePreviousOneIsUsed() {
        Server s = new Server("2026112219");
        EpaAqi.Result first = EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW, null, s);
        assertEquals(51, first.aqi, 0);
        assertEquals(2, s.calls.size());
        assertEquals(51, EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW + 60000, first.save, s).aqi, 0);
        assertEquals(3, s.calls.size()); // asks again for 20:00, but does not download 19:00 twice
    }

    @Test
    public void aDifferentPlaceIsLookedUpAfresh() {
        Server s = new Server("2026112220");
        EpaAqi.Result first = EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW, null, s);
        assertEquals(35, EpaAqi.current(42.6267, -71.3622, NOW, first.save, s).aqi, 0);
        assertEquals(2, s.calls.size());
    }

    @Test
    public void outsideNorthAmericaNothingIsDownloaded() {
        Server s = new Server("2026112220");
        assertTrue(Double.isNaN(EpaAqi.current(51.5, -0.13, NOW, null, s).aqi));
        assertEquals(0, s.calls.size());
    }

    @Test
    public void whereNoMonitorIsNearTheFileIsNotDownloadedAgainForADay() {
        Server s = new Server("2026112220", "2026112221", "2026112320");
        EpaAqi.Result first = EpaAqi.current(45, -100, NOW, null, s);
        assertTrue(Double.isNaN(first.aqi));
        assertTrue(Double.isNaN(EpaAqi.current(45, -100, NOW + HOUR, first.save, s).aqi));
        assertEquals(1, s.calls.size());
        EpaAqi.current(45, -100, NOW + 24 * HOUR, first.save, s);
        assertEquals(2, s.calls.size());
    }

    @Test
    public void aNearbyButSilentMonitorIsAskedAboutAgainNextHour() {
        Server s = new Server("2026112220", "2026112221");
        EpaAqi.Result first = EpaAqi.current(40.086941, -108.761002, NOW, null, s);
        EpaAqi.current(40.086941, -108.761002, NOW + HOUR, first.save, s);
        assertEquals(2, s.calls.size());
    }

    @Test
    public void whenTheDownloadFailsTheLastReadingIsKeptForUpTo3Hours() {
        Server s = new Server("2026112220");
        EpaAqi.Result first = EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW, null, s);
        s.offline = true;
        assertEquals(51, EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW + 2 * HOUR, first.save, s).aqi, 0);
        assertTrue(Double.isNaN(EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW + 4 * HOUR, first.save, s).aqi));
    }

    // ----- the value shared with the web app -----

    @Test
    public void aResultSavedByTheWebAppIsReused() {
        // What www/js/epa-aqi.js stores after the same download
        String fromApp = "{\"stamp\":\"2026112220\",\"lat\":42.48,\"lon\":-71.1,\"aqi\":51,\"monitors\":6,\"at\":" + NOW + "}";
        Server s = new Server("2026112220");
        assertEquals(51, EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW + 60000, fromApp, s).aqi, 0);
        assertEquals(0, s.calls.size());
    }

    @Test
    public void theSavedResultUsesTheFieldsTheWebAppReads() throws Exception {
        JSONObject saved = new JSONObject(EpaAqi.current(STONEHAM[0], STONEHAM[1], NOW, null, new Server("2026112220")).save);
        assertEquals("2026112220", saved.getString("stamp"));
        assertEquals(51, saved.getDouble("aqi"), 0);
        assertEquals(42.48, saved.getDouble("lat"), 0);
        assertEquals(-71.1, saved.getDouble("lon"), 0);
        assertEquals(NOW, saved.getLong("at"));
        assertTrue(saved.getInt("monitors") > 0);
        // "No reading" must be JSON null, which the web side tests for
        JSONObject none = new JSONObject(EpaAqi.current(45, -100, NOW, null, new Server("2026112220")).save);
        assertTrue(none.isNull("aqi"));
        assertEquals(0, none.getInt("monitors"));
    }
}
