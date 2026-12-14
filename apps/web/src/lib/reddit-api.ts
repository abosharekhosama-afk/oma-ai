import { api, invalidateApiCache } from './api';

export type RedditSubredditRow = {
  name: string;
  title: string;
  subscribers: number | null;
  over18: boolean;
  icon_url: string | null;
  submission_type: string;
  moderator: boolean;
  profile: boolean;
};

export type RedditFlairRow = { id: string; text: string; text_editable: boolean };

export type RedditRequirements = {
  flair_required: boolean;
  title_min_length: number | null;
  title_max_length: number | null;
  body_restriction: string | null;
};

export type RedditTargetOptions = {
  subreddit?: string | null;
  title?: string | null;
  kind?: 'self' | 'link' | 'image' | null;
  url?: string | null;
  flairId?: string | null;
  flairText?: string | null;
  nsfw?: boolean | null;
  spoiler?: boolean | null;
};

export type PublishTargetOptionsRow = {
  social_page_id: string;
  network: string;
  options: Record<string, unknown>;
};

export const REDDIT_TITLE_MAX = 300;

/** Default Reddit title: the caption's first non-empty line (Reddit max 300 chars). */
export function defaultRedditTitle(caption: string): string {
  const first = (caption || '').split(/\r?\n/).find((l) => l.trim()) ?? '';
  return first.trim().slice(0, REDDIT_TITLE_MAX);
}

export function redditSubreddits(pageId: string) {
  return api<{ data: { subreddits: RedditSubredditRow[] } }>(
    `/api/v1/social-pages/${encodeURIComponent(pageId)}/reddit/subreddits`,
  );
}

export function redditFlairs(pageId: string, subreddit: string) {
  return api<{ data: { flairs: RedditFlairRow[]; requirements: RedditRequirements | null } }>(
    `/api/v1/social-pages/${encodeURIComponent(pageId)}/reddit/flairs?subreddit=${encodeURIComponent(subreddit)}`,
  );
}

export function getPublishTargetOptions(contentId: string) {
  return api<{ data: { targets: PublishTargetOptionsRow[] } }>(
    `/api/v1/content/${encodeURIComponent(contentId)}/publish-target-options`,
  );
}

export async function savePublishTargetOptions(
  contentId: string,
  socialPageId: string,
  options: RedditTargetOptions,
) {
  const res = await api<{ data: { social_page_id: string; options: RedditTargetOptions } }>(
    `/api/v1/content/${encodeURIComponent(contentId)}/publish-targets/${encodeURIComponent(socialPageId)}/options`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ options }),
    },
  );
  invalidateApiCache(`/api/v1/content/${contentId}`);
  return res;
}
