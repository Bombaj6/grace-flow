/**
 * Grace Flow — Cloudflare Worker Entrypoint
 * Serves static assets from ./public and handles telemetry, stats, version, and edge state.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-admin-key'
};

const DEFAULT_TIMER_STATE = {
  edgeMode: true,
  mode: 'digital',
  status: 'stopped',
  durationSeconds: 1800,
  remainingSeconds: 1800,
  title: 'Pre-Service Prayer',
  activeItemId: null,
  stageMessage: '',
  stageMessageVisible: false,
  stageMessageFlash: false,
  blackout: false,
  warningThresholdSec: 300,
  criticalThresholdSec: 60,
  theme: 'dark'
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS
    }
  });
}

async function hashIp(ip) {
  if (!ip) return 'anon_' + Math.random().toString(36).substring(2, 10);
  const encoded = new TextEncoder().encode(`${ip}-grace-flow-salt`);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .substring(0, 16);
}

function defaultStats() {
  const now = new Date().toISOString();
  return {
    totalPageViews: 0,
    totalOperatorViews: 0,
    totalStageViews: 0,
    totalCountdownsStarted: 0,
    totalSecondsElapsed: 0,
    uniqueVisitors: 0,
    visitorHashes: {},
    devices: { Desktop: 0, Tablet: 0, Mobile: 0 },
    operatingSystems: { Mac: 0, Windows: 0, iOS: 0, Android: 0, Linux: 0, Other: 0 },
    firstSeen: now,
    lastSeen: now
  };
}

async function loadStats(env) {
  if (!env.STATS_KV) return defaultStats();
  try {
    const raw = await env.STATS_KV.get('grace_flow_stats', 'json');
    return raw ? { ...defaultStats(), ...raw } : defaultStats();
  } catch (err) {
    console.error(JSON.stringify({ event: 'kv_read_error', message: err.message }));
    return defaultStats();
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const adminPasscode = env.ADMIN_PASSCODE || 'peter2026';

    // 1. Version & attribution endpoint
    if (pathname === '/api/version' && request.method === 'GET') {
      return jsonResponse({
        name: 'Grace Flow',
        version: '1.0.0',
        author: 'Peter Olatunji',
        instagram: '@_mayowapeter',
        instagramUrl: 'https://instagram.com/_mayowapeter',
        releaseDate: '2026-10-17',
        latestVersion: '1.0.0',
        title: 'Grace Flow v1.0.0 — Official Launch',
        releaseNotes: [
          '100% Offline Church Countdown & Stage Production System',
          'Digital, Analog Circular Ring, and Wall Clock presentation modes',
          'Full Stage Confidence Monitor with instant stage messages and chime audio',
          'Customizable hotkeys and quick blackout mode',
          'Dedicated standalone desktop apps for macOS (.dmg) and Windows (.exe)'
        ],
        downloadUrl: 'https://github.com/Bombaj6/grace-flow/releases/latest'
      });
    }

    // 2. Edge-mode state / schedule / templates / network-info endpoints
    if (pathname === '/api/state') {
      if (request.method === 'GET') {
        return jsonResponse(DEFAULT_TIMER_STATE);
      }
      if (request.method === 'POST') {
        return jsonResponse({ success: true, edgeMode: true });
      }
    }

    if (pathname === '/api/schedule') {
      return jsonResponse({ edgeMode: true, activeSchedule: [] });
    }

    if (pathname === '/api/templates') {
      return jsonResponse({ edgeMode: true, templates: [] });
    }

    if (pathname === '/api/network-info' && request.method === 'GET') {
      return jsonResponse({
        edgeMode: true,
        port: 443,
        addresses: [],
        stageUrls: [`${url.origin}/stage`],
        localStageUrl: `${url.origin}/stage`
      });
    }

    // 3. Telemetry endpoint
    if (pathname === '/api/telemetry' && request.method === 'POST') {
      try {
        const data = await request.json().catch(() => ({}));
        const clientIp =
          request.headers.get('cf-connecting-ip') ||
          (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
        const ipHash = await hashIp(clientIp);
        const now = new Date().toISOString();

        const stats = await loadStats(env);
        stats.totalPageViews += 1;
        if (data.page === 'stage') {
          stats.totalStageViews += 1;
        } else {
          stats.totalOperatorViews += 1;
        }

        if (!stats.visitorHashes[ipHash]) {
          stats.visitorHashes[ipHash] = { firstSeen: now, visits: 1, lastSeen: now };
        } else {
          stats.visitorHashes[ipHash].visits += 1;
          stats.visitorHashes[ipHash].lastSeen = now;
        }
        stats.uniqueVisitors = Object.keys(stats.visitorHashes).length;
        stats.lastSeen = now;

        const dev = data.device || 'Desktop';
        stats.devices[dev] = (stats.devices[dev] || 0) + 1;

        const osName = data.os || 'Other';
        stats.operatingSystems[osName] = (stats.operatingSystems[osName] || 0) + 1;

        if (env.STATS_KV) {
          await env.STATS_KV.put('grace_flow_stats', JSON.stringify(stats));
        }

        return jsonResponse({ success: true });
      } catch (err) {
        console.error(JSON.stringify({ event: 'telemetry_error', message: err.message }));
        return jsonResponse({ error: err.message }, 400);
      }
    }

    // 4. Admin passcode verification
    if (pathname === '/api/stats/verify' && request.method === 'POST') {
      try {
        const body = await request.json().catch(() => ({}));
        if (body.key && body.key === adminPasscode) {
          return jsonResponse({ success: true });
        }
        return jsonResponse({ error: 'Incorrect admin passcode' }, 401);
      } catch (err) {
        return jsonResponse({ error: 'Invalid request' }, 400);
      }
    }

    // 5. Protected creator stats endpoint
    if (pathname === '/api/stats' && request.method === 'GET') {
      const authHeader = request.headers.get('x-admin-key') || url.searchParams.get('key');
      if (authHeader !== adminPasscode) {
        return jsonResponse({ error: 'Unauthorized. Admin passcode required.' }, 401);
      }

      const stats = await loadStats(env);
      return jsonResponse({
        liveConnectedScreens: 1,
        timerStatus: 'edge',
        activeTitle: 'Cloudflare Edge',
        totalPageViews: stats.totalPageViews,
        totalOperatorViews: stats.totalOperatorViews,
        totalStageViews: stats.totalStageViews,
        totalCountdownsStarted: stats.totalCountdownsStarted,
        totalMinutesElapsed: Math.round((stats.totalSecondsElapsed || 0) / 60),
        uniqueVisitors: Object.keys(stats.visitorHashes || {}).length,
        devices: stats.devices,
        operatingSystems: stats.operatingSystems,
        firstSeen: stats.firstSeen,
        lastSeen: stats.lastSeen
      });
    }

    // 6. Static asset route aliases
    const routeMap = {
      '/': '/landing.html',
      '/home': '/landing.html',
      '/home.html': '/landing.html',
      '/app': '/index.html',
      '/app/': '/index.html',
      '/app.html': '/index.html',
      '/console': '/index.html',
      '/live': '/index.html',
      '/stage': '/stage.html',
      '/stage/': '/stage.html',
      '/stats': '/stats.html',
      '/stats/': '/stats.html'
    };

    const mappedPath = routeMap[pathname];
    if (mappedPath) {
      const assetUrl = new URL(mappedPath, url.origin);
      return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
    }

    return env.ASSETS.fetch(request);
  }
};
