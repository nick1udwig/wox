import twitterText from "twitter-text";

export const MAX_WEIGHTED_LENGTH = 280;

export function weightedLength(text: string): { weightedLength: number; valid: boolean; maxWeightedLength: number } {
  const result = twitterText.parseTweet(text);
  return {
    weightedLength: result.weightedLength,
    valid: result.valid && text.trim().length > 0,
    maxWeightedLength: MAX_WEIGHTED_LENGTH,
  };
}

