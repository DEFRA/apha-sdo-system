import { config } from '#/config/config.js'
import { submissionIdentity } from '#/server/forms/services/submission-identity.js'

import { LABORATORY_DETAILS_FIELD_NAMES } from './laboratory-details.js'
import { ACCREDITATION_OPTIONS, tests } from './qualifying-tests.js'

/**
 * A lab's latest diagnostic tests submission: whether the pipeline has
 * accepted it, which decides whether the lab may report Animal Health
 * Regulations (see diagnostic-tests-gate.js), and the tests and laboratory
 * details it gave, which the diagnostic tests and laboratory details pages
 * start from.
 *
 * Each lab has one record, kept by the lab's name (the `organisationId` of
 * its submission.json records, see submission-identity.js, which its
 * submission history is asked for by too) in the shared server cache (Redis
 * on CDP), so every user of the lab sees the same, whichever instance
 * serves them:
 *
 *   { referenceNumber, submittedAt, accepted,
 *     tests: { [testKey]: accreditation },
 *     laboratoryDetails: { [field]: text } }
 *
 * Each submission replaces it as not accepted yet; the gate marks it
 * accepted once the pipeline has. A record the gate keeps for a submission
 * it only knows from the API carries no tests or laboratory details.
 */

const SEGMENT = 'labDiagnosticTests'
const ONE_YEAR_MS = 31536000000

const MEMO_KEY = 'labDiagnosticTestsRecord'

/**
 * Called when the diagnostic tests routes are registered.
 * @param {import('@hapi/hapi').Server} server
 */
export function registerLabDiagnosticTestsStore(server) {
  server.app.labDiagnosticTests = server.cache({
    cache: config.get('session.cache.name'),
    segment: SEGMENT,
    expiresIn: ONE_YEAR_MS
  })
}

function cacheOf(request) {
  return request.server?.app?.labDiagnosticTests ?? null
}

function labOf(request) {
  return submissionIdentity(request.auth?.credentials?.user).organisationId
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isLabRecord(value) {
  return isRecord(value) && typeof value.referenceNumber === 'string'
}

async function readRecord(request) {
  const cache = cacheOf(request)
  const lab = labOf(request)

  if (!cache || !lab) {
    return null
  }

  try {
    const record = await cache.get(lab)

    return isLabRecord(record) ? record : null
  } catch (error) {
    request.logger?.warn?.(
      { err: error },
      "The lab's diagnostic tests could not be read"
    )

    return null
  }
}

async function writeRecord(request, record) {
  const cache = cacheOf(request)
  const lab = labOf(request)

  if (!cache || !lab) {
    return
  }

  try {
    await cache.set(lab, record)
    request.app[MEMO_KEY] = Promise.resolve(record)
  } catch (error) {
    request.logger?.error?.(
      { err: error, referenceNumber: record.referenceNumber },
      "The lab's diagnostic tests could not be kept"
    )
  }
}

/**
 * The signed-in user's lab's latest diagnostic tests submission as kept, or
 * null when nothing is kept for it, it has no lab, or it cannot be read
 * (which is logged). Read once per request.
 * @param {import('@hapi/hapi').Request} request
 * @returns {Promise<{ referenceNumber: string, submittedAt?: string, accepted?: boolean, tests?: Record<string, string>, laboratoryDetails?: Record<string, string> } | null>}
 */
export function getLabDiagnosticTestsRecord(request) {
  request.app[MEMO_KEY] ??= readRecord(request)

  return request.app[MEMO_KEY]
}

// Tests no longer in the catalogue and accreditations no longer offered are
// dropped. A record left with nothing reads as none: the tests it named can
// no longer be reported against.
function selectionsOf(record) {
  const selections = tests
    .filter((test) => ACCREDITATION_OPTIONS.includes(record?.[test.key]))
    .map((test) => ({ test, accreditation: record[test.key] }))

  return selections.length > 0 ? selections : null
}

/**
 * The tests of the signed-in user's lab's latest diagnostic tests
 * submission, in catalogue order and in the shape parseDiagnosticTestsPayload
 * reads a posted form into, or null when none are kept. What the diagnostic
 * tests page starts from.
 * @param {import('@hapi/hapi').Request} request
 * @returns {Promise<{ test: object, accreditation: string }[] | null>}
 */
export async function getLabDiagnosticTests(request) {
  return selectionsOf((await getLabDiagnosticTestsRecord(request))?.tests)
}

/**
 * The laboratory details of the signed-in user's lab's latest diagnostic
 * tests submission, with a field it has no text for as null, or null when
 * none are kept. Only a starting point for the laboratory details page,
 * which validates what it is sent.
 * @param {import('@hapi/hapi').Request} request
 * @returns {Promise<Record<string, string | null> | null>}
 */
export async function getLabDetails(request) {
  const record = (await getLabDiagnosticTestsRecord(request))?.laboratoryDetails

  if (!isRecord(record)) {
    return null
  }

  const details = Object.fromEntries(
    LABORATORY_DETAILS_FIELD_NAMES.map((name) => [
      name,
      typeof record[name] === 'string' ? record[name] : null
    ])
  )

  return Object.values(details).some((value) => value !== null) ? details : null
}

/**
 * Keeps a delivered diagnostic tests submission as the signed-in user's
 * lab's latest, not accepted yet, replacing what it had: until the pipeline
 * accepts it, the lab's Animal Health Regulations reports are held back.
 * Blank laboratory details are left out. It has been delivered by then, so
 * a failure is logged rather than thrown.
 * @param {import('@hapi/hapi').Request} request
 * @param {object} submission
 * @param {{ referenceNumber: string, submittedAt: string }} submission.submission - the record delivered (see buildDiagnosticTestsSubmission)
 * @param {{ test: { key: string }, accreditation: string }[]} submission.selections - validated selections
 * @param {Record<string, string | null>} submission.laboratoryDetails - normalised answers
 */
export async function recordLabDiagnosticTests(
  request,
  { submission, selections, laboratoryDetails }
) {
  await writeRecord(request, {
    referenceNumber: submission.referenceNumber,
    submittedAt: submission.submittedAt,
    accepted: false,
    tests: Object.fromEntries(
      selections.map(({ test, accreditation }) => [test.key, accreditation])
    ),
    laboratoryDetails: Object.fromEntries(
      LABORATORY_DETAILS_FIELD_NAMES.filter(
        (name) => typeof laboratoryDetails?.[name] === 'string'
      ).map((name) => [name, laboratoryDetails[name]])
    )
  })
}

/**
 * Marks the signed-in user's lab's diagnostic tests submission as accepted
 * by the pipeline, so that the gate no longer asks the API. Without a
 * record, one is kept for the submission. When the lab has submitted again
 * since the submission was looked up, the newer one is left as it is. A
 * failure is logged rather than thrown.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ referenceNumber: string, submittedAt?: string | null }} submission - the submission the pipeline accepted
 */
export async function markLabDiagnosticTestsAccepted(
  request,
  { referenceNumber, submittedAt = null }
) {
  const current = await readRecord(request)

  if (current && current.referenceNumber !== referenceNumber) {
    return
  }

  await writeRecord(
    request,
    current
      ? { ...current, accepted: true }
      : { referenceNumber, submittedAt, accepted: true }
  )
}
