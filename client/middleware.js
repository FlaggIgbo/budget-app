const PRODUCTION_API_FALLBACK = 'https://budget-app-api-ayk6.onrender.com';

export const config = {
  matcher: '/api/:path*',
};

function normalizeOrigin(rawUrl) {
  return (rawUrl || '').trim().replace(/\/+$/, '');
}

export function resolveApiProxyTarget(env = process.env) {
  const vercelEnv = (env.VERCEL_ENV || '').trim().toLowerCase();
  const explicitTarget = normalizeOrigin(env.API_PROXY_TARGET);

  if (vercelEnv === 'production') {
    return explicitTarget || PRODUCTION_API_FALLBACK;
  }

  // Preview / Development deployments must target the Render dev backend, never prod by accident
  return explicitTarget || normalizeOrigin(env.PREVIEW_API_PROXY_TARGET);
}

export default function middleware(request) {
  const targetOrigin = resolveApiProxyTarget(process.env);
  if (!targetOrigin) {
    return new Response(
      JSON.stringify({
        error:
          'API_PROXY_TARGET is not configured for this Vercel preview/development deployment. Set API_PROXY_TARGET to your Render development backend URL in Vercel Project Settings -> Environment Variables.',
      }),
      {
        status: 503,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      }
    );
  }

  const incomingUrl = new URL(request.url);
  const destinationUrl = `${targetOrigin}${incomingUrl.pathname}${incomingUrl.search}`;

  return new Response(null, {
    headers: {
      'x-middleware-rewrite': destinationUrl,
    },
  });
}
