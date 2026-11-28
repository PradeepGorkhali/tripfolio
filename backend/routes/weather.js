import { Router } from 'express';

export const weatherRouter = Router();

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const weatherCache = new Map();
const elevationCache = new Map();

function setBoundedCache(cache, key, value) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function parseCoordinates(query) {
  const lat = Number(query.lat);
  const lng = Number(query.lng);
  if (
    query.lat === undefined ||
    query.lng === undefined ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
  };
}

function parseOptionalElevation(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, value: null };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < -500 || num > 9000) {
    return { valid: false, value: null };
  }
  return { valid: true, value: Math.round(num) };
}

function formatDayLabel(dateIso, index) {
  if (index === 0) return 'Today';
  const parsed = new Date(`${dateIso}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateIso;
  return parsed.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function mapWmoCode(code) {
  if (code === 0) return { label: 'Clear sky', kind: 'clear' };
  if (code === 1 || code === 2) return { label: 'Partly cloudy', kind: 'partly-cloudy' };
  if (code === 3) return { label: 'Overcast', kind: 'cloudy' };
  if (code === 45 || code === 48) return { label: 'Foggy', kind: 'fog' };
  if (code >= 51 && code <= 57) return { label: 'Drizzle', kind: 'drizzle' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    return { label: 'Rain', kind: 'rain' };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { label: 'Snow', kind: 'snow' };
  }
  if (code >= 95) return { label: 'Thunderstorm', kind: 'storm' };
  return { label: 'Fair', kind: 'partly-cloudy' };
}

async function fetchOpenMeteoElevation(lat, lng) {
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  if (elevationCache.has(key)) {
    return elevationCache.get(key) ?? null;
  }

  const url = new URL('https://api.open-meteo.com/v1/elevation');
  url.searchParams.set('latitude', lat.toFixed(6));
  url.searchParams.set('longitude', lng.toFixed(6));

  const response = await fetch(url.toString(), {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    return null;
  }

  const data = await response.json();
  const raw = Array.isArray(data?.elevation) ? data.elevation[0] : null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const rounded = Math.round(raw);
    setBoundedCache(elevationCache, key, rounded);
    return rounded;
  }
  return null;
}

weatherRouter.get('/elevation', async (req, res) => {
  const coords = parseCoordinates(req.query);
  if (!coords) {
    return res.status(400).json({ error: 'Valid lat (-90..90) and lng (-180..180) are required.' });
  }

  try {
    const elevationM = await fetchOpenMeteoElevation(coords.lat, coords.lng);
    return res.json({ elevationM });
  } catch {
    return res.status(502).json({ error: 'Unable to retrieve elevation at this time.' });
  }
});

weatherRouter.get('/weather', async (req, res) => {
  const coords = parseCoordinates(req.query);
  if (!coords) {
    return res.status(400).json({ error: 'Valid lat (-90..90) and lng (-180..180) are required.' });
  }

  const elevParam = parseOptionalElevation(req.query.elevation);
  if (!elevParam.valid) {
    return res.status(400).json({ error: 'Elevation must be between -500 and 9000 meters.' });
  }

  const elevKey = elevParam.value !== null ? String(elevParam.value) : 'auto';
  const cacheKey = `${coords.lat.toFixed(5)},${coords.lng.toFixed(5)},${elevKey}`;
  const cached = weatherCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return res.json(cached.data);
  }

  try {
    const targetElev =
      elevParam.value !== null
        ? elevParam.value
        : await fetchOpenMeteoElevation(coords.lat, coords.lng);

    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', coords.lat.toFixed(6));
    url.searchParams.set('longitude', coords.lng.toFixed(6));
    if (targetElev !== null && Number.isFinite(targetElev)) {
      url.searchParams.set('elevation', String(Math.round(targetElev)));
    }
    url.searchParams.set(
      'current',
      'temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code'
    );
    url.searchParams.set(
      'daily',
      'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
    );
    url.searchParams.set('timezone', 'auto');
    url.searchParams.set('forecast_days', '4');

    const response = await fetch(url.toString(), {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      return res.status(502).json({ error: `Weather forecast unavailable (${response.status}).` });
    }

    const data = await response.json();
    if (!data?.current || !Array.isArray(data?.daily?.time) || data.daily.time.length === 0) {
      return res.status(502).json({ error: 'Weather data unavailable for these coordinates.' });
    }

    const currentMapped = mapWmoCode(data.current.weather_code ?? 0);
    const daily = data.daily.time.slice(0, 4).map((dateIso, idx) => {
      const code = data.daily?.weather_code?.[idx] ?? 0;
      const mapped = mapWmoCode(code);
      return {
        dateIso,
        label: formatDayLabel(dateIso, idx),
        conditionLabel: mapped.label,
        kind: mapped.kind,
        maxTempC: Math.round(
          data.daily?.temperature_2m_max?.[idx] ?? data.current?.temperature_2m ?? 0
        ),
        minTempC: Math.round(
          data.daily?.temperature_2m_min?.[idx] ?? data.current?.temperature_2m ?? 0
        ),
        precipChance: Math.round(data.daily?.precipitation_probability_max?.[idx] ?? 0),
      };
    });

    const rawTemp = data.current.temperature_2m ?? 0;
    const resolvedElev =
      targetElev !== null && Number.isFinite(targetElev)
        ? Math.round(targetElev)
        : typeof data.elevation === 'number' && Number.isFinite(data.elevation)
          ? Math.round(data.elevation)
          : null;

    const forecast = {
      tempC: Math.round(rawTemp * 10) / 10,
      conditionLabel: currentMapped.label,
      kind: currentMapped.kind,
      windKmh: Math.round(data.current.wind_speed_10m ?? 0),
      humidityPct: Math.round(data.current.relative_humidity_2m ?? 0),
      precipChance: daily[0]?.precipChance ?? 0,
      elevationM: resolvedElev,
      daily,
      source: 'open-meteo',
    };

    setBoundedCache(weatherCache, cacheKey, { data: forecast, fetchedAt: Date.now() });
    return res.json(forecast);
  } catch {
    return res.status(502).json({ error: 'Failed to retrieve forecast from weather provider.' });
  }
});
