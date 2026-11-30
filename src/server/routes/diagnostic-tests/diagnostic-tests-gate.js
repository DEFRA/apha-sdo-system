import { config } from '#/config/config.js'
import { canUpdateDiagnosticTests } from '#/server/auth/report-access.js'
import {
  diagnosticTestsSubmissionType,
  howToReportPath,
  reportTypesBySlug
} from '#/server/forms/report-types.js'
import {
  SUBMISSION_STATUS,
  getSubmissionPage
} from '../previous-submissions/submission-history.js'
import {
  getLabDiagnosticTestsRecord,
  markLabDiagnosticTestsAccepted
} from './lab-diagnostic-tests.js'

/**
 * A lab's first step is to submit the diagnostic tests it uses, and its
 * Animal Health Regulations reports can only be submitted while the
 * pipeline has accepted its latest diagnostic tests submission, since the
 * qualifying tests belong to that report: each update holds them back again
 * until it is accepted. Other report types are not held back, so a lab that
 * also reports Bat rabies carries on doing so.
 *
 * The latest submission is the one kept for the lab (see
 * lab-diagnostic-tests.js), or, when none is, the newest the APHA SDO API
 * returns. Once accepted it is marked so, and the API is no longer asked.
 * Until then the API is asked for the lab's diagnostic tests (see
 * src/server/routes/previous-submissions/submission-history.js); when it
 * cannot be read, reports stay held back. With the API turned off, as
 * locally, a submission kept for the lab is taken as accepted.
 */

const HELD_BACK_REPORT_TYPE_CODE = 'AHR'

const MEMO_KEY = 'diagnosticTestsStatus'

/**
 * Where a lab's latest diagnostic tests submission is, as the gate sees it.
 */
export const DIAGNOSTIC_TESTS_STATUS = {
  NOT_SET_UP: 'not-set-up',
  PROCESSING: 'processing',
  REJECTED: 'rejected',
  UNAVAILABLE: 'unavailable',
  ACCEPTED: 'accepted'
}

/**
 * Whether the report type's qualifying tests are the lab's diagnostic tests,
 * so updating them is offered alongside reporting it.
 * @param {{ code: string }} [reportType] - an entry of the report type registry
 */
export function carriesDiagnosticTests(reportType) {
  return reportType?.code === HELD_BACK_REPORT_TYPE_CODE
}

/**
 * Where the API has the submission: accepted when any of its rows is (the
 * API can list one submission more than once, an earlier row still
 * running), otherwise rejected when any is, otherwise still processing,
 * which is also what a submission the API does not return yet is.
 */
function statusOfSubmission(submissions, referenceNumber) {
  const statuses = new Set(
    submissions
      .filter((submission) => submission.referenceNumber === referenceNumber)
      .map(({ status }) => status)
  )

  if (statuses.has(SUBMISSION_STATUS.ACCEPTED)) {
    return DIAGNOSTIC_TESTS_STATUS.ACCEPTED
  }

  return statuses.has(SUBMISSION_STATUS.REJECTED)
    ? DIAGNOSTIC_TESTS_STATUS.REJECTED
    : DIAGNOSTIC_TESTS_STATUS.PROCESSING
}

async function readDiagnosticTestsStatus(request) {
  const record = await getLabDiagnosticTestsRecord(request)

  if (record?.accepted) {
    return DIAGNOSTIC_TESTS_STATUS.ACCEPTED
  }

  if (!config.get('submissionHistoryApi.enabled')) {
    return record
      ? DIAGNOSTIC_TESTS_STATUS.ACCEPTED
      : DIAGNOSTIC_TESTS_STATUS.NOT_SET_UP
  }

  let page

  try {
    page = await getSubmissionPage(request, [diagnosticTestsSubmissionType])
  } catch {
    return DIAGNOSTIC_TESTS_STATUS.UNAVAILABLE
  }

  const { submissions } = page
  const latest = record ?? submissions[0]

  if (!latest) {
    return DIAGNOSTIC_TESTS_STATUS.NOT_SET_UP
  }

  const status = statusOfSubmission(submissions, latest.referenceNumber)

  if (status === DIAGNOSTIC_TESTS_STATUS.ACCEPTED) {
    await markLabDiagnosticTestsAccepted(request, latest)
  }

  return status
}

/**
 * Where the signed-in user's lab's latest diagnostic tests submission is:
 * one of DIAGNOSTIC_TESTS_STATUS. Worked out once per request; a failure to
 * read the API is logged by the submission history.
 * @param {import('@hapi/hapi').Request} request
 * @returns {Promise<string>}
 */
export function diagnosticTestsStatusOf(request) {
  request.app[MEMO_KEY] ??= readDiagnosticTestsStatus(request)

  return request.app[MEMO_KEY]
}

/**
 * Whether the report type cannot be submitted because the pipeline has not
 * accepted the lab's latest diagnostic tests. A user who cannot update the
 * diagnostic tests is not held back by them.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ code: string }} [reportType] - an entry of the report type registry
 */
export async function isHeldBackForDiagnosticTests(request, reportType) {
  if (
    !carriesDiagnosticTests(reportType) ||
    !canUpdateDiagnosticTests(request.auth?.credentials?.user)
  ) {
    return false
  }

  return (
    (await diagnosticTestsStatusOf(request)) !==
    DIAGNOSTIC_TESTS_STATUS.ACCEPTED
  )
}

/**
 * onPostAuth extension, after restrictReportJourneys: a held-back report
 * journey opened directly (/{slug}, /{slug}/{path}, the web form journey,
 * /{slug}/how-to-report/start-new and the engine's preview routes) sends the
 * user to the report type's "How would you like to report" screen, whose
 * banner says why and which offers only updating the tests. That screen is
 * let through. Requests without a session are left to the cookie strategy,
 * and the lab's tests are only looked up for such a journey.
 */
export async function requireDiagnosticTestsFirst(request, h) {
  const reportType = reportTypesBySlug.get(request.params?.slug)

  if (
    !carriesDiagnosticTests(reportType) ||
    request.path === howToReportPath(reportType) ||
    !request.auth.isAuthenticated ||
    !(await isHeldBackForDiagnosticTests(request, reportType))
  ) {
    return h.continue
  }

  request.logger?.info?.(
    {
      userId: request.auth.credentials?.user?.id,
      reportType: reportType.code
    },
    'User opened a report journey before their diagnostic tests were accepted'
  )

  return h.redirect(howToReportPath(reportType)).takeover()
}
