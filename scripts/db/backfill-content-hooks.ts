/**
 * OPT-IN, NOT RUN BY ANY DEPLOY OR JOB: tag existing posts with their hook type and CTA type.
 *
 * New and edited posts are tagged automatically on save / publish, and the analytics page
 * classifies untagged posts on the fly (read-only), so this backfill is optional: it only stores
 * the tags so the numbers are stable and queryable.
 *
 *   DATABASE_URL=... pnpm exec tsx scripts/db/backfill-content-hooks.ts                 # dry run
 *   DATABASE_URL=... CONTENT_HOOKS_BACKFILL_CONFIRM=yes \
 *     pnpm exec tsx scripts/db/backfill-content-hooks.ts --apply [--tenant=ID] [--limit=2000]
 *
 * - Dry run by default: prints how many posts would be tagged, writes nothing.
 * - --apply needs CONTENT_HOOKS_BACKFILL_CONFIRM=yes.
 * - Deterministic rules only (no AI calls, no credits). Posts that already have a hook tag, and
 *   posts without a caption, are skipped. Re-run with the same limit to continue.
 */
import { backfillContentTags } from '@oma/db';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const arg = (name: string) => args.find((a) => a.startsWith('--' + name + '='))?.split('=')[1];

async function main() {
  if (apply && process.env.CONTENT_HOOKS_BACKFILL_CONFIRM !== 'yes') {
    console.error(
      'Refusing to write: set CONTENT_HOOKS_BACKFILL_CONFIRM=yes together with --apply.',
    );
    process.exit(2);
  }
  const limit = Number(arg('limit'));
  const stats = await backfillContentTags({
    tenantId: arg('tenant'),
    limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
    apply,
  });
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...stats }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
