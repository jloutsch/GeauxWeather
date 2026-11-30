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

package com.geauxweather.app;

import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Measured US AQI from EPA AirNow monitors for the widgets, used instead of the Open-Meteo (CAMS) model
 * where a monitor is within 25 km. The Java copy of www/js/epa-aqi.js: same choice of reading, same
 * saved value (so the app and this job never download the same hourly file twice), same tests.
 * AirNow's key-free feed is one file per hour for every monitor, about 1 MB.
 */
final class EpaAqi {
    private static final String BASE = "https://files.airnowtech.org/airnow/";
    /** { stamp, lat, lon, aqi, monitors, at } — also read and written by www/js/epa-aqi.js */
    static final String KEY = "geauxweather_epa";
    private static final double MAX_KM = 25;
    private static final long HOUR = 3600 * 1000L;
    private static final String[] POLLUTANTS = {"OZONE_AQI", "PM10_AQI", "PM25_AQI", "NO2_AQI"};

    private EpaAqi() {}

    /** What one file says about one place. */
    static final class Scan {
        /** NaN when no monitor within 25 km has a reading. */
        double aqi = Double.NaN;
        /** Active monitors within 25 km. */
        int monitors;
    }

    /** The reading to show, plus the value to store when a file was downloaded (else null). */
    static final class Result {
        final double aqi;
        final String save;

        Result(double aqi, String save) {
            this.aqi = aqi;
            this.save = save;
        }
    }

    /** Opens one hourly file; null when it is not published yet (404); throws on any other failure. */
    interface Source {
        BufferedReader open(String url) throws Exception;
    }

    /** One line of the file: every field is quoted, and site names can contain commas. */
    private static List<String> fields(String line) {
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < line.length(); i++) {
            char ch = line.charAt(i);
            if (ch == '"') quoted = !quoted;
            else if (ch == ',' && !quoted) {
                out.add(cur.toString());
                cur.setLength(0);
            } else cur.append(ch);
        }
        out.add(cur.toString());
        return out;
    }

    private static double km(double lat1, double lon1, double lat2, double lon2) {
        double rad = Math.PI / 180;
        double x = (lon2 - lon1) * rad * Math.cos((lat1 + lat2) / 2 * rad);
        double y = (lat2 - lat1) * rad;
        return 6371 * Math.sqrt(x * x + y * y);
    }

    private static double number(List<String> f, int i) {
        if (i >= f.size() || f.get(i).isEmpty()) return Double.NaN;
        try {
            return Double.parseDouble(f.get(i));
        } catch (NumberFormatException e) {
            return Double.NaN;
        }
    }

    /**
     * Monitors measure different pollutants, so each pollutant is read from the nearest monitor within
     * 25 km that reports it; the AQI is the highest of those (how the AQI is defined). Reads line by
     * line, so the 1 MB file is never held in memory.
     */
    static Scan scan(BufferedReader reader, double lat, double lon) throws IOException {
        Scan result = new Scan();
        String line = reader.readLine();
        List<String> head = fields(line == null ? "" : line);
        int iLat = head.indexOf("Latitude");
        int iLon = head.indexOf("Longitude");
        int iStatus = head.indexOf("Status");
        int[] cols = new int[POLLUTANTS.length];
        for (int p = 0; p < cols.length; p++) cols[p] = head.indexOf(POLLUTANTS[p]);
        if (iLat < 0 || iLon < 0 || iStatus < 0) return result;
        for (int c : cols) if (c < 0) return result;

        double[] nearestKm = new double[cols.length];
        double[] nearestAqi = new double[cols.length];
        java.util.Arrays.fill(nearestKm, Double.POSITIVE_INFINITY);
        java.util.Arrays.fill(nearestAqi, Double.NaN);
        while ((line = reader.readLine()) != null) {
            if (line.isEmpty()) continue;
            List<String> f = fields(line);
            double d = km(lat, lon, number(f, iLat), number(f, iLon));
            if (!(d <= MAX_KM)) continue; // also skips rows whose position does not parse
            if (iStatus < f.size() && "Active".equals(f.get(iStatus))) result.monitors++;
            for (int p = 0; p < cols.length; p++) {
                double v = number(f, cols[p]);
                if (!Double.isNaN(v) && d < nearestKm[p]) {
                    nearestKm[p] = d;
                    nearestAqi[p] = v;
                }
            }
        }
        for (double v : nearestAqi) {
            if (!Double.isNaN(v) && (Double.isNaN(result.aqi) || v > result.aqi)) result.aqi = v;
        }
        return result;
    }

    /** North America, where AirNow's monitors are; elsewhere the file is never downloaded. */
    static boolean inRegion(double lat, double lon) {
        return lat >= 7 && lat <= 84 && lon >= -170 && lon <= -50;
    }

    /** "2026112220" for the UTC hour that started hoursBack hours before the current one. */
    static String fileStamp(long nowMs, int hoursBack) {
        SimpleDateFormat f = new SimpleDateFormat("yyyyMMddHH", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(nowMs - hoursBack * HOUR));
    }

    static String fileUrl(String stamp) {
        return BASE + stamp.substring(0, 4) + "/" + stamp.substring(0, 8) + "/HourlyAQObs_" + stamp + ".dat";
    }

    /**
     * The measured AQI for this place: NaN when there is none to show (outside North America, no monitor
     * within 25 km, or the download failed and the last reading is over 3 hours old).
     *
     * @param savedJson the stored result of the last download (from here or the web app), or null
     */
    static Result current(double lat, double lon, long nowMs, String savedJson, Source source) {
        if (!inRegion(lat, lon)) return new Result(Double.NaN, null);
        JSONObject saved = null;
        try {
            if (savedJson != null) saved = new JSONObject(savedJson);
            // Same place as the saved result (to about 1 km)?
            if (saved != null && (Math.abs(saved.getDouble("lat") - lat) > 0.01 || Math.abs(saved.getDouble("lon") - lon) > 0.01)) {
                saved = null;
            }
        } catch (Exception e) {
            saved = null;
        }
        String savedStamp = saved == null ? "" : saved.optString("stamp", "");
        double savedAqi = saved == null || saved.isNull("aqi") ? Double.NaN : saved.optDouble("aqi", Double.NaN);
        // No monitor here: look again tomorrow rather than download 1 MB an hour to learn the same
        if (saved != null && saved.optInt("monitors", -1) == 0 && nowMs - saved.optLong("at", 0) < 24 * HOUR) {
            return new Result(Double.NaN, null);
        }

        try {
            // The file for the hour before this one appears about 20 minutes into the hour; until then, the one before
            for (int back = 1; back <= 2; back++) {
                String stamp = fileStamp(nowMs, back);
                if (stamp.equals(savedStamp)) return new Result(savedAqi, null);
                BufferedReader reader = source.open(fileUrl(stamp));
                if (reader == null) continue;
                Scan found;
                try {
                    found = scan(reader, lat, lon);
                } finally {
                    reader.close();
                }
                JSONObject save = new JSONObject();
                save.put("stamp", stamp);
                save.put("lat", lat);
                save.put("lon", lon);
                save.put("aqi", Double.isNaN(found.aqi) ? JSONObject.NULL : (Object) found.aqi);
                save.put("monitors", found.monitors);
                save.put("at", nowMs);
                return new Result(found.aqi, save.toString());
            }
        } catch (Exception e) {
            // offline or a server error: fall through to the last reading
        }
        boolean recent = !savedStamp.isEmpty() && savedStamp.compareTo(fileStamp(nowMs, 3)) >= 0;
        return new Result(recent ? savedAqi : Double.NaN, null);
    }

    /** For the widget job: reads and stores the shared result, and downloads over HTTPS. */
    static double current(SharedPreferences prefs, double[] loc) {
        Result r = current(loc[0], loc[1], System.currentTimeMillis(), prefs.getString(KEY, null), EpaAqi::download);
        if (r.save != null) {
            prefs.edit().putString(KEY, r.save).apply();
            Log.i(WidgetRefreshWorker.TAG, "epa aqi: downloaded, "
                    + (Double.isNaN(r.aqi) ? "no reading within 25 km" : String.valueOf(Math.round(r.aqi))));
        }
        return r.aqi;
    }

    private static BufferedReader download(String urlStr) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(30000);
        conn.setRequestProperty("User-Agent", "GeauxWeather/1.0 (Android; FOSS; +https://github.com/tunefriend/GeauxWeather)");
        int code = conn.getResponseCode();
        if (code == 404) {
            conn.disconnect();
            return null;
        }
        if (code < 200 || code >= 300) {
            conn.disconnect();
            throw new IOException("AirNow " + code);
        }
        // Closing the reader closes the stream, which releases the connection
        return new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
    }
}
