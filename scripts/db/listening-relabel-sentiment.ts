/**
 * OPT-IN, NOT RUN BY ANY DEPLOY OR JOB: re-label stored listening mentions with the lexicon
 * sentiment engine (packages/domain/src/listening/sentiment.ts).
 *
 * New mentions are labelled automatically; existing rows are left alone on purpose. Run this by
 * hand only if you want old rows re-scored.
 *
 *   DATABASE_URL=... pnpm exec tsx scripts/db/listening-relabel-sentiment.ts                # dry run
 *   DATABASE_URL=... LISTENING_RELABEL_CONFIRM=yes \
 *     pnpm exec tsx scripts/db/listening-relabel-sentiment.ts --apply [--tenant=ID] [--since=2026-11-01]
 *
 * - Dry run by default: prints how many rows would change, writes nothing.
 * - --apply needs LISTENING_RELABEL_CONFIRM=yes.
 * - Rows with sentimentLocked=true (manual labels) are never touched.
 * - Only sentiment, sentimentScore, sentimentConfidence and sentimentSource are written.
 * - Rows already labelled by the AI classifier are skipped.
 */
import { getPrisma } from '@oma/db';
import { analyzeSentiment } from '@oma/domain';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const arg = (name: string) => args.find((a) => a.startsWith('--' + name + '='))?.split('=')[1];
const tenantId = arg('tenant');
const since = arg('since');
const BATCH = 500;

async function main() {
  if (apply && process.env.LISTENING_RELABEL_CONFIRM !== 'yes') {
    console.error('Refusing to write: set LISTENING_RELABEL_CONFIRM=yes together with --apply.');
    process.exit(2);
  }
  const prisma = getPrisma();
  const where = {
    sentimentLocked: false,
    OR: [{ sentimentSource: null }, { sentimentSource: 'LEXICON' }],
    ...(tenantId ? { tenantId } : {}),
    ...(since ? { capturedAt: { gte: new Date(since) } } : {}),
  };
  let cursor: string | undefined;
  let seen = 0;
  let changed = 0;
  for (;;) {
    const rows = await prisma.listeningHit.findMany({
      where,
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, content: true, sentiment: true },
    });
    if (!rows.length) break;
    for (const row of rows) {
      seen += 1;
      const next = analyzeSentiment(row.content);
      if (next.label !== row.sentiment) changed += 1;
      if (apply) {
        await prisma.listeningHit.updateMany({
          where: { id: row.id, sentimentLocked: false },
          data: {
            sentiment: next.label,
            sentimentScore: next.score,
            sentimentConfidence: next.confidence,
            sentimentSource: 'LEXICON',
          },
        });
      }
    }
    cursor = rows[rows.length - 1]!.id;
  }
  console.log(
    (apply ? 'Applied' : 'Dry run') +
      ': ' +
      seen +
      ' rows scanned, ' +
      changed +
      ' label changes' +
      (apply ? '' : ' (nothing written)'),
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => process.exit(process.exitCode ?? 0));
