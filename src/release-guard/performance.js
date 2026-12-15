import { count, id, instant, issue, list, platform, positive, timestamp, validate } from './validation.js';

export const compareFields = { baselineId: id, platform, ageHours: positive, samples: list };
const sampleFields = {
  campaignId: id, platform, postId: id, publishedAt: timestamp, observedAt: timestamp,
  views: positive, likes: count, comments: count, shares: count,
};

const round = value => Number(value.toFixed(4));

// Two measurements of the same campaign at the requested age are ambiguous.
// Exclude both rather than let file order select the winner.
export function compare(input, { now }) {
  const { baselineId, ageHours } = input;
  const targetMs = ageHours * 3_600_000;
  if (!Number.isSafeInteger(targetMs)) {
    return { status: 'INVALID', issues: [issue('INVALID_AGE', '$.ageHours', 'Use a target age representable in milliseconds.')] };
  }
  const campaigns = new Map();
  const posts = new Map();
  const measurements = [];
  for (const [index, sample] of input.samples.entries()) {
    const path = '$.samples[' + index + ']';
    const reasons = [];
    const measurement = { index, reasons };
    measurements.push(measurement);
    if (!validate(sample, sampleFields, path, reasons)) continue;

    const { campaignId, postId, views, likes, comments, shares } = sample;
    measurement.campaignId = campaignId;
    const observed = instant(sample.observedAt);
    measurement.ageMs = observed - instant(sample.publishedAt);
    if (observed > now) {
      reasons.push(issue('FUTURE_SAMPLE', path + '.observedAt', 'Use a measurement already collected at evaluation time.'));
    }
    if (measurement.ageMs !== targetMs) {
      reasons.push(issue('AGE_MISMATCH', path, 'Supply a snapshot at exactly ' + ageHours + ' elapsed hours after publication.'));
    }
    if (sample.platform !== input.platform) {
      reasons.push(issue('PLATFORM_MISMATCH', path + '.platform', 'Compare metrics from the selected platform only.'));
    }
    if (likes > views || !Number.isSafeInteger(likes + comments + shares)) {
      reasons.push(issue('INVALID_METRICS', path, 'Check likes against views and ensure the engagement sum is a safe integer.'));
    }
    if (reasons.length) continue;
    campaigns.set(campaignId, (campaigns.get(campaignId) ?? 0) + 1);
    posts.set(postId, (posts.get(postId) ?? 0) + 1);
  }

  const excluded = [];
  const eligible = [];
  for (const measurement of measurements) {
    const { index, campaignId, reasons } = measurement;
    const sample = input.samples[index];
    if (!reasons.length && (campaigns.get(campaignId) > 1 || posts.get(sample.postId) > 1)) {
      reasons.push(issue('AMBIGUOUS_SAMPLE', '$.samples[' + index + ']', 'Supply one distinct post and observation per campaign at this age.'));
    }
    if (reasons.length) {
      excluded.push(measurement);
      continue;
    }
    const { views, likes, comments, shares } = sample;
    eligible.push({ campaignId, views, likes, comments, shares, rate: 100 * ((likes + comments + shares) / views) });
  }
  const issues = [];
  const baseline = eligible.find(row => row.campaignId === baselineId);
  if (!baseline) issues.push(issue('MISSING_BASELINE', '$.baselineId', 'Supply one eligible measurement for the chosen baseline.'));
  if (eligible.length < 2) issues.push(issue('TOO_FEW_CAMPAIGNS', '$.samples', 'Supply at least two distinct eligible campaigns.'));
  const rows = issues.length ? [] : eligible.map(({ rate, ...counts }) => ({
    ...counts, engagementPct: round(rate), viewsDelta: counts.views - baseline.views, engagementDeltaPp: round(rate - baseline.rate),
  }));
  return { status: issues.length ? 'BLOCKED' : 'COMPARABLE', issues, platform: input.platform, baselineId, ageHours, rows, excluded };
}
