const port = Number(process.env.HEALTH_PORT || 4319);
const host = process.env.HEALTH_HOST || '127.0.0.1';

try {
  const response = await fetch(`http://${host}:${port}/health`, {
    signal: AbortSignal.timeout(4000)
  });
  if (!response.ok) process.exit(1);
  const body = await response.json();
  if (body?.ok !== true) process.exit(1);
  process.exit(0);
} catch {
  process.exit(1);
}
