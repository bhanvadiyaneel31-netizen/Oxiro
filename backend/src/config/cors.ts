import cors from 'cors';

/**
 * Resolves CORS options based on runtime environment and configured frontend origin allowlist.
 *
 * In production:
 * - Requires explicit, non-empty FRONTEND_URL.
 * - Supports comma-separated origin allowlist.
 * - Rejects unapproved origins with an explicit CORS policy violation error.
 * - Permissively allows origin-less server-to-server / curl requests.
 * - Supports credentials and explicit allowed headers/methods.
 *
 * In development / test:
 * - Uses permissive '*' origin for convenient local development and testing.
 */
export function getCorsOptions(
  nodeEnv = process.env.NODE_ENV,
  frontendUrl = process.env.FRONTEND_URL
): cors.CorsOptions {
  const isProduction = nodeEnv === 'production';
  const allowedHeaders = [
    'Content-Type',
    'Authorization',
    'X-API-Key',
    'x-tenant-id',
    'x-agent-id',
    'X-Hub-Signature-256',
  ];
  const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

  if (!isProduction) {
    return {
      origin: '*',
      methods,
      allowedHeaders,
    };
  }

  const origins = (frontendUrl || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) {
        return callback(null, true);
      }
      if (origins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS policy violation: Origin "${origin}" is not allowed`));
    },
    methods,
    allowedHeaders,
    credentials: true,
  };
}
