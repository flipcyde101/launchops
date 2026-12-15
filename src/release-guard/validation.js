import { PLATFORMS } from '../constants.js';

export const issue = (code, path, message) => ({ code, path, message });
const rule = (test, message) => ({ test, message });
export const oneOf = (...values) => rule(value => values.includes(value),
  'Expected ' + values.map(item => JSON.stringify(item)).join(' or ') + '.');
export const id = rule(value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value),
  'Supply a stable ID of 1 to 128 characters, starting with a letter or digit. Use only letters, digits, dot, underscore, colon or hyphen.');
export const platform = oneOf(...PLATFORMS);
export const list = rule(Array.isArray, 'Supply an array. Use [] only for a verified empty set.');
export const object = rule(value => value !== null && typeof value === 'object' && !Array.isArray(value),
  'Supply a JSON object.');
export const text = rule(value => typeof value === 'string' && value.trim() !== '', 'Supply a nonempty string.');
export const complete = rule(value => value === true, 'Obtain a complete snapshot before checking. Partial exports cannot establish absence.');
export const positive = rule(value => Number.isSafeInteger(value) && value > 0, 'Supply a positive safe integer.');
export const count = rule(value => Number.isSafeInteger(value) && value >= 0, 'Supply a nonnegative safe integer.');

// Date.parse alone accepts offset-free input and normalizes impossible calendar dates.
export function instant(value) {
  if (typeof value !== 'string') return NaN;
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,3})?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  if (!parts || parts[2] === '-00:00') return NaN;
  const wall = new Date(parts[1] + 'Z');
  if (!Number.isFinite(wall.getTime()) || wall.toISOString().slice(0, 19) !== parts[1]) return NaN;
  return Date.parse(value);
}

export const timestamp = rule(value => Number.isFinite(instant(value)),
  'Supply a real ISO date and time with seconds and an explicit offset, such as 2026-12-15T12:00:00-07:00.');

const zone = rule(value => {
  if (typeof value !== 'string' || !/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'Supply a recognized IANA zone such as America/Denver, or UTC.');

const languages = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });
const language = rule(value => {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/.test(value)) return false;
  return !/^(und|mul|zxx)(-|$)/.test(value) && Intl.getCanonicalLocales(value)[0] === value && Boolean(languages.of(value));
}, 'Supply a specific canonical language tag such as en, en-US or zh-Hant.');

export const identity = {
  campaignId: id, idempotencyKey: id, platform, accountId: id,
  mediaSha256: rule(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    'Supply the SHA-256 of the exact selected file as 64 lowercase hex digits.'),
};

export const intent = {
  ...identity, language, visibility: oneOf('public', 'unlisted', 'private'),
  scheduledAt: timestamp, timeZone: zone,
};

export const receipt = {
  ...intent, status: oneOf('ACCEPTED'), receiptId: id, postId: id, receivedAt: timestamp,
};

// A closed schema prevents an ignored extra field from overriding the apparent intent.
export function validate(value, schema, path, issues) {
  const start = issues.length;
  if (!object.test(value)) {
    issues.push(issue('INVALID_OBJECT', path, object.message));
    return false;
  }
  for (const [key, check] of Object.entries(schema)) {
    const field = path + '.' + key;
    if (!Object.hasOwn(value, key)) issues.push(issue('MISSING_FIELD', field, check.message));
    else if (!check.test(value[key])) issues.push(issue('INVALID_FIELD', field, check.message));
  }
  if (Object.keys(value).some(key => !Object.hasOwn(schema, key))) {
    issues.push(issue('UNKNOWN_FIELD', path, 'Remove fields outside the v1 schema or use the matching export version.'));
  }
  if (schema.timeZone && zone.test(value.timeZone) && timestamp.test(value.scheduledAt)) {
    const format = new Intl.DateTimeFormat('en-US', { timeZone: value.timeZone, timeZoneName: 'longOffset' });
    const name = format.formatToParts(instant(value.scheduledAt)).find(part => part.type === 'timeZoneName').value;
    const required = name === 'GMT' ? '+00:00' : name.slice(3);
    if (required !== offset(value.scheduledAt)) {
      issues.push(issue('ZONE_OFFSET_MISMATCH', path + '.scheduledAt',
        'The zone uses ' + required + ' at that instant. Recheck the intended local time, DST and explicit offset.'));
    }
  }
  return issues.length === start;
}

function offset(value) {
  return value.endsWith('Z') ? '+00:00' : value.slice(-6);
}

export function compareIntent(expected, observed, path, issues) {
  for (const field of Object.keys(intent)) {
    if (field === 'scheduledAt') continue;
    if (expected[field] !== observed[field]) {
      const code = field.replace(/[A-Z]/g, letter => '_' + letter).toUpperCase() + '_MISMATCH';
      issues.push(issue(code, path + '.' + field, 'Check ' + field + ' against the approved record before proceeding.'));
    }
  }
  if (instant(expected.scheduledAt) !== instant(observed.scheduledAt)) {
    issues.push(issue('INSTANT_MISMATCH', path + '.scheduledAt', 'Restore the exact approved scheduled instant.'));
  }
  if (offset(expected.scheduledAt) !== offset(observed.scheduledAt)) {
    issues.push(issue('OFFSET_MISMATCH', path + '.scheduledAt', 'Restore the approved local offset and check the DST transition.'));
  }
}
