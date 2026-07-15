import type { CandidateFormat } from '../../../packages/relay-contract/src/index.ts';

export type PostFormatInput = {
  body?: string;
  url?: string;
  gallery?: readonly unknown[];
  secureMedia?: {
    type?: string;
    redditVideo?: unknown;
    oembed?: unknown;
  };
};

/**
 * Devvit does not expose a single post-type discriminator on Post. Keep this
 * inference conservative: only known Reddit/direct-media signals are treated
 * as media. An ordinary link with a thumbnail remains a link.
 */
export function inferCandidateFormat(post: PostFormatInput): CandidateFormat {
  const hasText = Boolean(post.body?.trim());

  if ((post.gallery?.length ?? 0) > 0) {
    return hasText ? 'mixed' : 'gallery';
  }

  if (isVideo(post)) {
    return hasText ? 'mixed' : 'video';
  }

  if (isDirectImage(post.url)) {
    return hasText ? 'mixed' : 'image';
  }

  return hasText ? 'text' : 'link';
}

function isVideo(post: PostFormatInput): boolean {
  if (post.secureMedia?.redditVideo) return true;
  if (post.secureMedia?.type?.toLowerCase().includes('video')) return true;
  if (!post.url) return false;
  try {
    const url = new URL(post.url);
    return url.hostname.toLowerCase() === 'v.redd.it' ||
      /\.(?:mp4|webm|mov)$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function isDirectImage(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return host === 'i.redd.it' || /\.(?:avif|gif|jpe?g|png|webp)$/i.test(url.pathname);
  } catch {
    return false;
  }
}
