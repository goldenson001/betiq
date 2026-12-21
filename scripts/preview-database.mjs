// Keep preview builds isolated from production credentials.
export function isIsolatedPreview(env = process.env) {
  return env.VERCEL_ENV === "preview" ||
    (env.VERCEL === "1" && env.VERCEL_GIT_COMMIT_REF === "betiq-v2");
}

function databaseIdentity(value) {
  try {
    const url = new URL(value);
    if (!["postgres:", "postgresql:"].includes(url.protocol)) return null;
    return url.hostname.toLowerCase().replace("-pooler.", ".") + ":" + (url.port || "5432") + url.pathname;
  } catch {
    return null;
  }
}

export function previewDatabaseUrl(env = process.env) {
  const dedicated = env.BETIQ_PREVIEW_DATABASE_URL;
  const identity = databaseIdentity(dedicated);
  if (!identity || identity === databaseIdentity(env.DATABASE_URL)) return undefined;
  return dedicated;
}

export function runtimeDatabaseUrl(env = process.env) {
  if (!isIsolatedPreview(env)) return env.DATABASE_URL;
  return previewDatabaseUrl(env);
}
