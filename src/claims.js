import fs from 'node:fs';

/**
 * Read-only numerical claim inventory and verification.
 *
 * The manifest is the only input. It declares a claim catalog, the evidence IDs the claims cite,
 * and explicit artifact identities with content excerpts and locations. Nothing here opens artifact
 * files, scans directories, parses binary media, touches SQLite, or publishes anything.
 */

export const CLAIMS_SCHEMA_VERSION = 1;
export const CLAIM_CLASSIFICATIONS = Object.freeze(['seeded', 'simulated', 'fixture-estimate', 'measured']);
export const LOCATION_TYPES = Object.freeze(['line', 'captionInterval', 'overlay', 'crop']);

export const CLAIMS_LIMITS = Object.freeze({
  maxManifestBytes: 256 * 1024,
  maxEvidence: 500,
  maxClaims: 200,
  maxArtifacts: 100,
  maxSources: 100,
  maxOccurrencesPerArtifact: 200,
  maxStringLength: 200,
  maxExcerptLength: 500,
});

/** Classifications that must carry a contextual label next to every occurrence. */
const LABEL_REQUIRED = new Set(['seeded', 'simulated', 'fixture-estimate']);
const LABEL_DESCRIPTION_OBSERVED = 'simulated or seeded';

const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/;
const ID_PATTERN =/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** A claim number is one literal: optional leading $, digits with optional thousands commas, optional decimals, optional trailing %. */
const NUMBER_LITERAL = /^\$?\d+(?:,\d{3})*(?:\.\d+)?%?$/;
/** Same grammar, found inside prose. Whole tokens only, so "194%", "94.5%" and "$1,250.00" never match "94%" or "$1,250". */
const NUMBER_TOKEN = /(?<![\w.,$])\$?\d+(?:,\d{3})*(?:\.\d+)?%?(?![\w]|[.,]\d)/g;
const LABEL_WORDS = {
  any: 'simulated|seeded|fixture[ -]estimates?',
  // simulated and seeded claims accept either of these two words
  observed: 'simulated|seeded',
  // a fixture-estimate claim needs a bona fide "fixture estimate"
  'fixture-estimate': 'fixture[ -]estimates?',
};

function labelSourceFor(classification) {
  let key = 'any';
  if (classification === 'fixture-estimate') key = 'fixture-estimate';
  else if (classification === 'simulated' || classification === 'seeded') key = 'observed';
  return `(?<![A-Za-z0-9_])(?:${LABEL_WORDS[key]})(?![A-Za-z0-9_])`;
}

const NEGATION_WORDS = new Set([
  'not',
  'non',
  'never',
  'no',
  'neither',
  'none',
  'nothing',
  'without',
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "doesn't",
  "don't",
  "didn't",
  "can't",
  'cannot',
  'isnt',
  'arent',
  'wasnt',
]);
/** Words that start a new phrase, so a label on the other side of one belongs to a different figure. */
const BREAK_WORDS = /(?<![A-Za-z0-9_])(?:and|but|or|nor|yet|while|whereas|vs|versus|than|then|plus)(?![A-Za-z0-9_])/gi;
const BREAK_WORD_SET = new Set(['and', 'but', 'or', 'nor', 'yet', 'while', 'whereas', 'vs', 'versus', 'than', 'then', 'plus']);
const CLAUSE_BREAK = /[,;.!?]/;

/**
 * Bind a label to one exact figure in a single excerpt. The qualifier must sit beside that figure:
 * a prefix such as "Simulated detection rate: 94%" (at most four plain words between), or a suffix
 * such as "94% (simulated)" (at most three plain words between). Search stops at clause punctuation,
 * at a distinct number, and at words such as "and"/"but". A label that sits between two figures with
 * no such separator is ambiguous and binds to neither. Negated labels ("not simulated") are reported
 * separately. Every exact occurrence of the figure must be bound.
 * Returns 'labeled', 'unlabeled' or 'negated'.
 */
export function bindLabel(excerpt, number, classification) {
  const source = labelSourceFor(classification);
  const spans = [];
  for (const match of excerpt.matchAll(NUMBER_TOKEN)) {
    spans.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
  }
  const targets = spans.filter((span) => span.text === number);
  if (targets.length === 0) return 'unlabeled';

  let sawUnlabeled = false;
  for (const target of targets) {
    const result = bindOne(excerpt, spans, target, source);
    if (result === 'negated') return 'negated';
    if (result === 'unlabeled') sawUnlabeled = true;
  }
  return sawUnlabeled ? 'unlabeled' : 'labeled';
}

function plainWords(text) {
  return text.match(/[A-Za-z][A-Za-z']*/g) || [];
}

/** True when a negation word appears in the same phrase before a label (after the last "and"/"but" style break). */
function hasNegation(phrase) {
  const breaks = [...phrase.matchAll(BREAK_WORDS)];
  const scoped = breaks.length > 0 ? phrase.slice(breaks[breaks.length - 1].index + breaks[breaks.length - 1][0].length) : phrase;
  return plainWords(scoped).some((w) => NEGATION_WORDS.has(w.toLowerCase()));
}

function bindOne(text, spans, target, source) {
  let left = 0;
  let right = text.length;
  let leftByNumber = false;
  let rightByNumber = false;
  for (const span of spans) {
    if (span.end <= target.start && span.end >= left) {
      left = span.end;
      leftByNumber = true;
    } else if (span.start >= target.end && span.start <= right) {
      right = span.start;
      rightByNumber = true;
    }
  }
  for (let i = target.start - 1; i >= left; i -= 1) {
    if (CLAUSE_BREAK.test(text[i])) {
      left = i + 1;
      leftByNumber = false;
      break;
    }
  }
  for (let i = target.end; i < right; i += 1) {
    if (CLAUSE_BREAK.test(text[i])) {
      right = i;
      rightByNumber = false;
      break;
    }
  }

  let before = text.slice(left, target.start);
  let after = text.slice(target.end, right);

  if (leftByNumber) {
    const breaks = [...before.matchAll(BREAK_WORDS)];
    before = breaks.length > 0 ? before.slice(breaks[breaks.length - 1].index + breaks[breaks.length - 1][0].length) : '';
  }
  if (rightByNumber) {
    const breaks = [...after.matchAll(BREAK_WORDS)];
    after = breaks.length > 0 ? after.slice(0, breaks[0].index) : '';
  }

  const states = [];

  const prefixMatches = [...before.matchAll(new RegExp(source, 'gi'))];
  if (prefixMatches.length > 0) {
    const m = prefixMatches[prefixMatches.length - 1];
    const gap = before.slice(m.index + m[0].length);
    const words = plainWords(gap);
    if (
      /^[A-Za-z' \t:()-]*$/.test(gap) &&
      words.length <= 4 &&
      !words.some((w) => BREAK_WORD_SET.has(w.toLowerCase()))
    ) {
      const negated = words.some((w) => NEGATION_WORDS.has(w.toLowerCase())) || hasNegation(before.slice(0, m.index));
      states.push(negated ? 'negated' : 'labeled');
    }
  }

  const suffix = new RegExp(source, 'i').exec(after);
  if (suffix) {
    const gap = after.slice(0, suffix.index);
    const words = plainWords(gap);
    if (
      /^[A-Za-z' \t:(-]*$/.test(gap) &&
      words.length <= 3 &&
      !words.some((w) => BREAK_WORD_SET.has(w.toLowerCase()))
    ) {
      const negated = words.some((w) => NEGATION_WORDS.has(w.toLowerCase()));
      states.push(negated ? 'negated' : 'labeled');
    }
  }

  if (states.includes('negated')) return 'negated';
  if (states.includes('labeled')) return 'labeled';
  return 'unlabeled';
}
const TIME_PART = '\\d{1,2}(?::\\d{2}){1,2}(?:\\.\\d{1,3})?';
const INTERVAL_PATTERN = new RegExp(`^(${TIME_PART})-(${TIME_PART})$`);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isBoundedString(value, max = CLAIMS_LIMITS.maxStringLength) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

/** Extract whole numeric tokens from one line of text. */
export function extractNumberTokens(text) {
  return String(text).match(NUMBER_TOKEN) || [];
}

function toSeconds(text) {
  return text.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
}

function parseLocation(location) {
  if (!isPlainObject(location)) {
    return { error: `location must be an object with exactly one of ${LOCATION_TYPES.join(', ')}` };
  }
  const keys = Object.keys(location);
  if (keys.length !== 1 || !LOCATION_TYPES.includes(keys[0])) {
    return { error: `location must have exactly one of ${LOCATION_TYPES.join(', ')}` };
  }
  const type = keys[0];
  const value = location[type];

  if (type === 'line') {
    if (!Number.isInteger(value) || value < 1 || value > 1_000_000) {
      return { error: 'location.line must be an integer >= 1' };
    }
    return { type, value, label: `line ${value}` };
  }

  if (type === 'captionInterval') {
    const match = typeof value === 'string' ? INTERVAL_PATTERN.exec(value) : null;
    if (!match) {
      return { error: 'location.captionInterval must look like "00:04-00:08" (mm:ss or hh:mm:ss, optional .ms)' };
    }
    if (toSeconds(match[1]) >= toSeconds(match[2])) {
      return { error: 'location.captionInterval start must be before its end' };
    }
    return { type, value, label: `caption ${value}` };
  }

  if (!isBoundedString(value)) {
    return { error: `location.${type} must be a non-empty label of at most ${CLAIMS_LIMITS.maxStringLength} characters` };
  }
  return { type, value, label: `${type} "${value}"` };
}

/**
 * Read one manifest file. Only this single explicit path is read, with a size bound applied first.
 * @param {string} file
 */
export function loadClaimsManifest(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    throw new Error(`Cannot read manifest "${file}": ${err && err.code ? err.code : String(err)}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Manifest "${file}" is not a regular file.`);
  }
  if (stat.size > CLAIMS_LIMITS.maxManifestBytes) {
    throw new Error(
      `Manifest "${file}" is ${stat.size} bytes, over the ${CLAIMS_LIMITS.maxManifestBytes} byte limit.`,
    );
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read manifest "${file}": ${err && err.code ? err.code : String(err)}`);
  }
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Manifest "${file}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function assertBounded(manifest) {
  if (!isPlainObject(manifest)) {
    throw new Error('Manifest must be a JSON object.');
  }
  if (manifest.schemaVersion !== CLAIMS_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported manifest schemaVersion ${JSON.stringify(manifest.schemaVersion)}. Expected ${CLAIMS_SCHEMA_VERSION}.`,
    );
  }
  const limits = [
    ['evidence', CLAIMS_LIMITS.maxEvidence],
    ['claims', CLAIMS_LIMITS.maxClaims],
    ['artifacts', CLAIMS_LIMITS.maxArtifacts],
  ];
  for (const [key, max] of limits) {
    if (!Array.isArray(manifest[key])) {
      throw new Error(`Manifest field "${key}" must be an array.`);
    }
    if (manifest[key].length > max) {
      throw new Error(`Manifest field "${key}" has ${manifest[key].length} entries, over the limit of ${max}.`);
    }
  }
  if (manifest.sources !== undefined) {
    if (!Array.isArray(manifest.sources)) {
      throw new Error('Manifest field "sources" must be an array when present.');
    }
    if (manifest.sources.length > CLAIMS_LIMITS.maxSources) {
      throw new Error(
        `Manifest field "sources" has ${manifest.sources.length} entries, over the limit of ${CLAIMS_LIMITS.maxSources}.`,
      );
    }
  }
  for (const artifact of manifest.artifacts) {
    if (
      isPlainObject(artifact) &&
      Array.isArray(artifact.occurrences) &&
      artifact.occurrences.length > CLAIMS_LIMITS.maxOccurrencesPerArtifact
    ) {
      throw new Error(
        `Artifact "${String(artifact.id)}" has ${artifact.occurrences.length} occurrences, over the limit of ${CLAIMS_LIMITS.maxOccurrencesPerArtifact}.`,
      );
    }
  }
}

/**
 * Verify a parsed manifest. Pure and read-only.
 * @param {unknown} manifest
 * @param {{ manifestPath?: string }} [options]
 */
export function verifyClaims(manifest, options = {}) {
  assertBounded(manifest);

  const findings = [];
  const add = (severity, code, message, extra = {}) => {
    findings.push({ severity, code, message, ...extra });
  };

  // Evidence
  const evidenceIds = new Set();
  manifest.evidence.forEach((entry, index) => {
    const path = `evidence[${index}]`;
    if (!isPlainObject(entry) || !isId(entry.id)) {
      add('error', 'malformed_evidence', `${path} must be an object with an "id" matching ${ID_PATTERN}.`, { path });
      return;
    }
    if (evidenceIds.has(entry.id)) {
      add('error', 'duplicate_evidence', `Evidence ID "${entry.id}" is defined more than once (${path}).`, {
        path,
        evidenceId: entry.id,
      });
      return;
    }
    evidenceIds.add(entry.id);
  });

  // Optional pinned sources and optional correction. Absent fields leave all behavior unchanged.
  const sources = new Map();
  (manifest.sources || []).forEach((entry, index) => {
    const path = `sources[${index}]`;
    if (!isPlainObject(entry) || !isId(entry.id) || typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
      add('error', 'malformed_source', `${path} needs an "id" and a 64 character hex "sha256".`, { path });
      return;
    }
    if (sources.has(entry.id)) {
      add('error', 'duplicate_source', `Source ID "${entry.id}" is defined more than once (${path}).`, {
        path,
        sourceId: entry.id,
      });
      return;
    }
    sources.set(entry.id, entry.sha256.toLowerCase());
  });
  let correctionOld = null;
  if (manifest.correction !== undefined) {
    const c = manifest.correction;
    if (!isPlainObject(c) || typeof c.oldSha256 !== 'string' || !SHA256_PATTERN.test(c.oldSha256)) {
      add('error', 'malformed_correction', 'correction needs a 64 character hex "oldSha256".', { path: 'correction' });
    } else {
      correctionOld = c.oldSha256.toLowerCase();
    }
  }
  const shortSha = (sha) => `${sha.slice(0, 12)}...`;
  /** Resolve an optional explicit sourceId; reports unknown IDs. Returns the pinned sha or undefined. */
  const resolveSource = (sourceId, path, label, extra) => {
    if (sourceId === undefined) return undefined;
    if (!isId(sourceId) || !sources.has(sourceId)) {
      add('error', 'unknown_source', `${label} cites source ${JSON.stringify(sourceId)} which is not in "sources".`, {
        path,
        ...extra,
      });
      return undefined;
    }
    return sources.get(sourceId);
  };

  // Claim catalog
  const claims = new Map();
  manifest.claims.forEach((entry, index) => {
    const path = `claims[${index}]`;
    if (!isPlainObject(entry) || !isId(entry.id)) {
      add('error', 'malformed_claim', `${path} must be an object with an "id" matching ${ID_PATTERN}.`, { path });
      return;
    }
    if (claims.has(entry.id)) {
      add('error', 'duplicate_claim', `Claim ID "${entry.id}" is defined more than once (${path}).`, {
        path,
        claimId: entry.id,
      });
      return;
    }
    if (typeof entry.number !== 'string' || !NUMBER_LITERAL.test(entry.number)) {
      add(
        'error',
        'invalid_number_literal',
        `Claim ${entry.id} "number" must be one literal such as "94%", "$1,250" or "1,284" (got ${JSON.stringify(entry.number)}).`,
        { path, claimId: entry.id },
      );
      return;
    }
    if (!isId(entry.evidenceId)) {
      add('error', 'malformed_claim', `Claim ${entry.id} needs an "evidenceId" matching ${ID_PATTERN}.`, {
        path,
        claimId: entry.id,
      });
      return;
    }
    if (!isBoundedString(entry.classification)) {
      add('error', 'malformed_claim', `Claim ${entry.id} needs a non-empty "classification".`, {
        path,
        claimId: entry.id,
      });
      return;
    }
    if (!evidenceIds.has(entry.evidenceId)) {
      add('error', 'missing_evidence', `Claim ${entry.id} cites evidence "${entry.evidenceId}" which is not in the evidence list.`, {
        path,
        claimId: entry.id,
        evidenceId: entry.evidenceId,
      });
    }
    const known = CLAIM_CLASSIFICATIONS.includes(entry.classification);
    if (!known) {
      add(
        'warning',
        'unknown_classification',
        `Claim ${entry.id} has classification "${entry.classification}", which is not one of ${CLAIM_CLASSIFICATIONS.join(', ')}. Its occurrences are left unverified.`,
        { path, claimId: entry.id },
      );
    }
    const sourceSha = resolveSource(entry.sourceId, path, `Claim ${entry.id}`, { claimId: entry.id });
    const lineage = {};
    if (sourceSha) {
      lineage.sourceId = entry.sourceId;
      lineage.sourceSha256 = sourceSha;
      if (correctionOld && sourceSha === correctionOld) {
        lineage.evidenceState = 'needs_refreshed_evidence';
        add(
          'warning',
          'needs_refreshed_evidence',
          `Claim ${entry.id} cites source ${entry.sourceId} (sha256 ${shortSha(sourceSha)}), the corrected old hash. Refresh its evidence before reuse.`,
          { path, claimId: entry.id },
        );
      }
    } else if (correctionOld) {
      lineage.lineage = 'unverified';
    }
    claims.set(entry.id, {
      id: entry.id,
      number: entry.number,
      evidenceId: entry.evidenceId,
      classification: entry.classification,
      ...lineage,
      known,
      occurrenceCount: 0,
      flaggedCount: 0,
      unverifiedCount: 0,
    });
  });
  const catalogNumbers = new Set([...claims.values()].map((claim) => claim.number));

  // Artifact identities (first pass: shape and duplicate IDs)
  const artifactIds = new Set();
  const accepted = [];
  manifest.artifacts.forEach((entry, index) => {
    const path = `artifacts[${index}]`;
    if (!isPlainObject(entry) || !isId(entry.id)) {
      add('error', 'malformed_artifact', `${path} must be an object with an "id" matching ${ID_PATTERN}.`, { path });
      return;
    }
    if (artifactIds.has(entry.id)) {
      add('error', 'duplicate_artifact', `Artifact ID "${entry.id}" is defined more than once (${path}).`, {
        path,
        artifactId: entry.id,
      });
      return;
    }
    const problems = [];
    if (!isBoundedString(entry.file)) problems.push('"file" (artifact filename)');
    if (!isBoundedString(entry.kind)) problems.push('"kind"');
    if (entry.available !== undefined && typeof entry.available !== 'boolean') problems.push('"available" (boolean)');
    if (entry.unavailableReason !== undefined && !isBoundedString(entry.unavailableReason)) {
      problems.push('"unavailableReason" (string)');
    }
    if (entry.occurrences !== undefined && !Array.isArray(entry.occurrences)) problems.push('"occurrences" (array)');
    if (entry.derivativeOf !== undefined && !isId(entry.derivativeOf)) problems.push('"derivativeOf" (artifact ID)');
    if (problems.length > 0) {
      add('error', 'malformed_artifact', `Artifact ${entry.id} (${path}) has invalid ${problems.join(', ')}.`, {
        path,
        artifactId: entry.id,
      });
      return;
    }
    artifactIds.add(entry.id);
    accepted.push({ entry, index });
  });

  // Artifact identities (second pass: occurrences)
  const artifactsOut = [];
  let occurrenceTotal = 0;
  let okTotal = 0;
  let flaggedTotal = 0;
  let unverifiedTotal = 0;
  let unavailableTotal = 0;

  for (const { entry, index } of accepted) {
    const available = entry.available !== false;
    const where = (occ) => `${entry.file} ${occ}`;
    const out = {
      id: entry.id,
      file: entry.file,
      kind: entry.kind,
      status: available ? 'available' : 'unavailable',
      occurrences: [],
    };
    if (entry.derivativeOf !== undefined) {
      out.derivativeOf = entry.derivativeOf;
      if (entry.derivativeOf === entry.id || !artifactIds.has(entry.derivativeOf)) {
        add(
          'error',
          'unknown_derivative_source',
          `Artifact ${entry.id} (${entry.file}) says it derives from "${entry.derivativeOf}", which is not another artifact in the manifest.`,
          { artifactId: entry.id, file: entry.file },
        );
      }
    }
    if (!available) {
      unavailableTotal += 1;
      if (entry.unavailableReason !== undefined) out.unavailableReason = entry.unavailableReason;
      add(
        'warning',
        'artifact_unavailable',
        `Artifact ${entry.id} (${entry.file}) is marked unavailable${entry.unavailableReason ? `: ${entry.unavailableReason}` : ''}. Its occurrences are preserved but unverified.`,
        { artifactId: entry.id, file: entry.file },
      );
    }

    const records = [];
    (entry.occurrences || []).forEach((occ, occIndex) => {
      const path = `artifacts[${index}].occurrences[${occIndex}]`;
      const base = { artifactId: entry.id, file: entry.file, path };
      if (!isPlainObject(occ)) {
        add('error', 'malformed_occurrence', `${where(path)} must be an object.`, base);
        return;
      }
      const location = parseLocation(occ.location);
      if (location.error) {
        add('error', 'malformed_location', `${where(path)}: ${location.error}.`, base);
        return;
      }
      if (
        typeof occ.excerpt !== 'string' ||
        occ.excerpt.trim().length === 0 ||
        occ.excerpt.length > CLAIMS_LIMITS.maxExcerptLength ||
        /[\r\n]/.test(occ.excerpt)
      ) {
        add(
          'error',
          'malformed_excerpt',
          `${where(location.label)}: excerpt must be one non-empty line or caption of at most ${CLAIMS_LIMITS.maxExcerptLength} characters.`,
          { ...base, location: location.label },
        );
        return;
      }
      const claim = typeof occ.claimId === 'string' ? claims.get(occ.claimId) : undefined;
      if (!claim) {
        add(
          'error',
          'unknown_claim',
          `${where(location.label)}: occurrence depicts claim ${JSON.stringify(occ.claimId)} which is not in the claim catalog.`,
          { ...base, location: location.label },
        );
        return;
      }

      const record = {
        claimId: claim.id,
        location: { type: location.type, value: location.value },
        locationLabel: location.label,
        excerpt: occ.excerpt,
        status: 'ok',
        findings: [],
        tokens: extractNumberTokens(occ.excerpt),
      };
      const occSha = resolveSource(occ.sourceId, path, where(location.label), {
        artifactId: entry.id,
        file: entry.file,
        location: location.label,
        claimId: claim.id,
      });
      if (occ.sourceId !== undefined && !occSha) record.status = 'flagged';
      if (occSha) {
        record.sourceId = occ.sourceId;
        record.sourceSha256 = occSha;
      }
      const flag = (code, message) => {
        record.findings.push(code);
        record.status = 'flagged';
        add('error', code, message, {
          artifactId: entry.id,
          file: entry.file,
          location: location.label,
          claimId: claim.id,
        });
      };

      if (!available) {
        record.status = 'unverified';
      } else if (!record.tokens.includes(claim.number)) {
        flag(
          'number_mismatch',
          `${where(location.label)}: excerpt for claim ${claim.id} does not contain the exact number "${claim.number}" (numbers found: ${record.tokens.length > 0 ? record.tokens.join(', ') : 'none'}).`,
        );
      } else if (!claim.known) {
        record.status = 'unverified';
      } else if (LABEL_REQUIRED.has(claim.classification)) {
        const bound = bindLabel(occ.excerpt, claim.number, claim.classification);
        if (bound === 'negated') {
          flag(
            'negated_label',
            `${where(location.label)}: claim ${claim.id} (${claim.number}, ${claim.classification}) sits next to a negated label such as "not simulated".`,
          );
        } else if (bound === 'unlabeled') {
          flag(
            'missing_label',
            `${where(location.label)}: claim ${claim.id} (${claim.number}, ${claim.classification}) has no ${claim.classification === 'fixture-estimate' ? 'fixture estimate' : LABEL_DESCRIPTION_OBSERVED} label beside that figure on the same line or caption (a label for another figure does not count).`,
          );
        }
      }
      if (occSha && correctionOld && occSha === correctionOld) {
        record.evidenceState = 'needs_refreshed_evidence';
        if (record.status === 'ok') record.status = 'unverified';
        add(
          'warning',
          'needs_refreshed_evidence',
          `${where(location.label)}: occurrence of claim ${claim.id} cites source ${record.sourceId} (sha256 ${shortSha(occSha)}), the corrected old hash. Refresh its evidence before reuse.`,
          { artifactId: entry.id, file: entry.file, location: location.label, claimId: claim.id },
        );
      }
      records.push({ record, claim });
    });

    // A catalog number shown in an excerpt must be declared as an occurrence of its claim at that spot.
    if (available) {
      const groups = new Map();
      for (const item of records) {
        const key = `${item.record.location.type}\u0000${item.record.location.value}\u0000${item.record.excerpt}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }
      for (const items of groups.values()) {
        const declared = new Set(items.map((item) => item.claim.number));
        const first = items[0].record;
        const reported = new Set();
        for (const token of first.tokens) {
          if (catalogNumbers.has(token) && !declared.has(token) && !reported.has(token)) {
            reported.add(token);
            first.findings.push('undeclared_number');
            first.status = 'flagged';
            add(
              'error',
              'undeclared_number',
              `${where(first.locationLabel)}: excerpt shows catalog number "${token}" but no occurrence declares which claim it depicts here.`,
              { artifactId: entry.id, file: entry.file, location: first.locationLabel },
            );
          }
        }
      }
    }

    for (const { record, claim } of records) {
      claim.occurrenceCount += 1;
      if (record.status === 'flagged') claim.flaggedCount += 1;
      if (record.status === 'unverified') claim.unverifiedCount += 1;
      occurrenceTotal += 1;
      if (record.status === 'ok') okTotal += 1;
      if (record.status === 'flagged') flaggedTotal += 1;
      if (record.status === 'unverified') unverifiedTotal += 1;
      const { tokens: _tokens, ...publicRecord } = record;
      out.occurrences.push(publicRecord);
    }
    artifactsOut.push(out);
  }

  for (const claim of claims.values()) {
    if (claim.occurrenceCount === 0) {
      add('warning', 'claim_unobserved', `Claim ${claim.id} (${claim.number}) has no declared occurrences in any artifact.`, {
        claimId: claim.id,
      });
    }
  }

  const errors = findings.filter((finding) => finding.severity === 'error').length;
  const warnings = findings.length - errors;
  const status = errors > 0 ? 'fail' : warnings > 0 ? 'incomplete' : 'pass';

  const claimList = [...claims.values()].map(({ known: _known, ...claim }) => claim);
  const lineage =
    manifest.sources !== undefined || manifest.correction !== undefined
      ? {
          pinnedSources: sources.size,
          correctionOldSha256: correctionOld,
          linkedClaims: claimList.filter((c) => c.sourceId).length,
          unverifiedLineageClaims: claimList.filter((c) => c.lineage === 'unverified').map((c) => c.id),
          needsRefreshedEvidence: findings.filter((f) => f.code === 'needs_refreshed_evidence').length,
        }
      : undefined;

  return {
    schemaVersion: CLAIMS_SCHEMA_VERSION,
    command: 'claims',
    readOnly: true,
    scope: 'Manifest-declared excerpts only. Artifact files are never opened, scanned or parsed, and nothing is published.',
    manifest: options.manifestPath ?? null,
    status,
    summary: {
      claims: claims.size,
      evidence: evidenceIds.size,
      artifacts: artifactsOut.length,
      unavailableArtifacts: unavailableTotal,
      occurrences: occurrenceTotal,
      ok: okTotal,
      flagged: flaggedTotal,
      unverified: unverifiedTotal,
      errors,
      warnings,
    },
    ...(lineage ? { lineage } : {}),
    claims: claimList,
    artifacts: artifactsOut,
    findings,
  };
}

/** Human-readable report. */
export function formatClaimsReport(report) {
  const s = report.summary;
  const lines = [];
  lines.push(`Claim verification: ${report.status.toUpperCase()} (${s.errors} errors, ${s.warnings} warnings)`);
  if (report.manifest) lines.push(`Manifest: ${report.manifest}`);
  lines.push(
    `Claims ${s.claims}, evidence ${s.evidence}, artifacts ${s.artifacts} (${s.unavailableArtifacts} unavailable), occurrences ${s.occurrences}: ${s.ok} ok, ${s.flagged} flagged, ${s.unverified} unverified`,
  );
  lines.push('Read-only: only manifest-declared excerpts are compared; artifact files are never opened.');

  lines.push('');
  lines.push('Findings:');
  if (report.findings.length === 0) {
    lines.push('  none');
  } else {
    for (const finding of report.findings) {
      lines.push(`  ${finding.severity.toUpperCase()} ${finding.code}: ${finding.message}`);
    }
  }

  lines.push('');
  lines.push('Claims:');
  if (report.claims.length === 0) {
    lines.push('  none');
  } else {
    for (const claim of report.claims) {
      lines.push(
        `  ${claim.id} ${claim.number} ${claim.classification} (${claim.evidenceId}): ${claim.occurrenceCount} occurrences, ${claim.flaggedCount} flagged, ${claim.unverifiedCount} unverified${claim.evidenceState ? ' [needs refreshed evidence]' : ''}${claim.lineage === 'unverified' ? ' [lineage unverified]' : ''}`,
      );
    }
  }

  lines.push('');
  lines.push('Artifacts:');
  if (report.artifacts.length === 0) {
    lines.push('  none');
  } else {
    for (const artifact of report.artifacts) {
      const derived = artifact.derivativeOf ? `, derived from ${artifact.derivativeOf}` : '';
      lines.push(`  ${artifact.file} [${artifact.kind}] ${artifact.status}${derived}`);
      for (const occ of artifact.occurrences) {
        lines.push(`    ${occ.status.toUpperCase()} ${occ.locationLabel} ${occ.claimId}: ${occ.excerpt}`);
      }
    }
  }
  return lines.join('\n');
}
