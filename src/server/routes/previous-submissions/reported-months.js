import { config } from '#/config/config.js'
import { reportTypesByCode } from '#/server/forms/report-types.js'
import { reportMonthYearLabel } from '#/server/forms/validation/report-file-name.js'
import { SUBMISSION_STATUS, getSubmissionPage } from './submission-history.js'

/**
 * The reports a lab has already submitted for a month, or under a
 * reference: what the "replace your report" confirmation is shown for
 * (see src/server/routes/replace-report).
 *
 * The APHA SDO API cannot be asked for one month or one reference, only for
 * a lab's history newest first, a page at a time, so the history is read
 * page by page until a match is found, the pages run out, or
 * `submissionHistoryApi.maxScanPages` have been read. The first page has the
 * reports the lab has just submitted (see pending-submissions.js), so a
 * report submitted a minute ago is found too.
 */

// A report still being processed or accepted holds the month's data; a
// rejected one never replaced anything
const REPLACEABLE_STATUSES = new Set([
  SUBMISSION_STATUS.ACCEPTED,
  SUBMISSION_STATUS.PROCESSING
])

// A report that can be submitted again from the previous submissions page
export const RESUBMITTABLE_STATUSES = new Set([
  SUBMISSION_STATUS.ACCEPTED,
  SUBMISSION_STATUS.REJECTED
])

function sameText(left, right) {
  return (
    typeof left === 'string' &&
    typeof right === 'string' &&
    left.trim().toLowerCase() === right.trim().toLowerCase()
  )
}

// A report's type and month, or null for a submission that is not a report
// or whose month is not known
function reportMonthKeyOf(submission) {
  const month = submission.reportMonthYear?.trim().toLowerCase()

  return reportTypesByCode.has(submission.reportType?.code) && month
    ? `${submission.reportType.code}:${month}`
    : null
}

/**
 * The references of the reports that have been resubmitted: a newer report
 * of the same type for the same month, still being processed or accepted,
 * has replaced them. A rejected report replaced nothing, so it resubmits
 * nothing. The diagnostic tests are not reports and are never resubmitted.
 * The history can list a report more than once (a row per pipeline run), so
 * a report is never taken to replace itself.
 * @param {{ referenceNumber: string, reportType: { code: string }, reportMonthYear: string | null, status: string }[]} submissions - newest first
 * @returns {Set<string>}
 */
export function resubmittedReferencesOf(submissions) {
  const newestByMonth = new Map()
  const resubmitted = new Set()

  for (const submission of submissions) {
    const key = reportMonthKeyOf(submission)

    if (!key) {
      continue
    }

    const newest = newestByMonth.get(key)

    if (!newest) {
      if (REPLACEABLE_STATUSES.has(submission.status)) {
        newestByMonth.set(key, submission.referenceNumber)
      }

      continue
    }

    if (newest !== submission.referenceNumber) {
      resubmitted.add(submission.referenceNumber)
    }
  }

  return resubmitted
}

function submittedTime(submission) {
  return Date.parse(submission?.submittedAt ?? '') || 0
}

/**
 * Whether a newer report of the same type for the same month has replaced
 * the submission.
 * @param {{ referenceNumber: string, submittedAt: string | null }} submission
 * @param {{ referenceNumber: string, submittedAt: string | null } | null} replacing - the month's newest report still being processed or accepted (see findReplacedSubmission)
 */
export function isResubmittedBy(submission, replacing) {
  return (
    Boolean(replacing) &&
    replacing.referenceNumber !== submission.referenceNumber &&
    submittedTime(replacing) > submittedTime(submission)
  )
}

/**
 * The first submission of the report type the predicate holds for, newest
 * first, or null. A failure to read the history is thrown.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ code: string }} reportType - an entry of the report type registry
 * @param {(submission: object) => boolean} predicate
 */
async function findSubmission(request, reportType, predicate) {
  const maxPages = config.get('submissionHistoryApi.maxScanPages')

  for (let page = 1; page <= maxPages; page++) {
    const { submissions, hasNextPage } = await getSubmissionPage(
      request,
      [reportType],
      { page }
    )
    const found = submissions.find(predicate)

    if (found) {
      return found
    }

    if (!hasNextPage) {
      return null
    }
  }

  return null
}

/**
 * The newest report of the type the signed-in user's lab has submitted for
 * the month, still being processed or accepted, or null when there is none.
 * A history that cannot be read is logged and taken as none: the report
 * date guidance already says a new report replaces the month's.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ code: string }} reportType - an entry of the report type registry
 * @param {{ month?: number|string, year?: number|string }} reportDate - the report date from form state
 */
export async function findReplacedSubmission(request, reportType, reportDate) {
  const monthYear = reportMonthYearLabel(reportDate)

  if (!monthYear) {
    return null
  }

  try {
    return await findSubmission(
      request,
      reportType,
      (submission) =>
        REPLACEABLE_STATUSES.has(submission.status) &&
        sameText(submission.reportMonthYear, monthYear)
    )
  } catch (error) {
    request.logger?.warn?.(
      { err: error, reportType: reportType.code, reportMonthYear: monthYear },
      'Reports already submitted for the month could not be read'
    )

    return null
  }
}

/**
 * The report of the type the signed-in user's lab submitted under the
 * reference, or null when the lab has submitted none. Finding it in the
 * lab's own history is what shows the reference is the lab's. A failure to
 * read the history is thrown.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ code: string }} reportType - an entry of the report type registry
 * @param {string} referenceNumber
 */
export function findSubmissionByReference(
  request,
  reportType,
  referenceNumber
) {
  return findSubmission(
    request,
    reportType,
    (submission) => submission.referenceNumber === referenceNumber
  )
}
