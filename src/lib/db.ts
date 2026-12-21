import { PrismaClient } from '@prisma/client'
import { isIsolatedPreview, runtimeDatabaseUrl } from '../../scripts/preview-database.mjs'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

// Never fall back to the original database in a Vercel preview, even if its
// DATABASE_URL is inherited. An unconfigured preview fails closed locally.
const preview = isIsolatedPreview()
const datasourceUrl = runtimeDatabaseUrl()

export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(preview ? { datasourceUrl: datasourceUrl || 'postgresql://unconfigured:unconfigured@127.0.0.1:1/isolated_preview?connect_timeout=1' } : {}),
    log: ['error'],
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
