import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { getPrisma } from '@oma/db';
import Redis from 'ioredis';

@Controller('api/v1/health')
export class HealthController {
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
        maxRetriesPerRequest: 1,
        lazyConnect: true,
      });
      await redis.connect();
      await redis.ping();
      await redis.quit();
      return { status: 'ready', ...(await this.migrationWarnings()) };
    } catch (e) {
      throw new ServiceUnavailableException({ status: 'not_ready', detail: String(e) });
    }
  }

  /**
   * A migration that started but never finished (failed `prisma migrate deploy`) leaves the
   * schema half-applied and every query touching it 500s. Surface it instead of reporting a
   * healthy service. Never fails readiness itself (the table may not exist on a fresh database).
   */
  private async migrationWarnings(): Promise<{ warnings?: string[] }> {
    try {
      const rows = await getPrisma().$queryRaw<{ migration_name: string }[]>`
        SELECT migration_name FROM "_prisma_migrations"
        WHERE finished_at IS NULL AND rolled_back_at IS NULL
        ORDER BY started_at DESC LIMIT 5`;
      if (!rows.length) return {};
      return {
        warnings: rows.map((r) => `migration_not_finished:${r.migration_name}`),
      };
    } catch {
      return {};
    }
  }
}
