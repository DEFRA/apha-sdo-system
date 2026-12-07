import Boom from '@hapi/boom'

import { POST_SIGN_IN_PATH } from '#/server/auth/auth-constants.js'
import { formatDate } from '#/config/nunjucks/filters/format-date.js'
import { FILES_UPLOAD_PATH } from '#/server/forms/definitions/report-journey.js'
import { definition as webFormDefinition } from '#/server/forms/definitions/animal-health-regulations-web-form.js'
import {
  howToReportPath,
  reportTypesBySlug
} from '#/server/forms/report-types.js'
import { loadPreviousWebFormEntries } from '#/server/forms/services/previous-web-form-entries.js'
import {
  describeWebFormDraft,
  getWebFormDraft,
  webFormResumePath
} from '#/server/forms/services/report-draft-cache-service.js'
import {
  RESUBMISSION_KEY,
  getJourneyState,
  isConfirmedFor,
  replaceReportPath,
  reportDateStateOf,
  reportMonthOf,
  resubmissionOf,
  setJourneyState,
  withoutReportDate
} from '#/server/forms/services/resubmission-state.js'
import {
  reportDateFromLabel,
  reportDateFromState,
  reportMonthYearLabel
} from '#/server/forms/validation/report-file-name.js'
import { PREVIOUS_SUBMISSIONS_PATH } from '../previous-submissions/controller.js'
import {
  RESUBMITTABLE_STATUSES,
  findReplacedSubmission,
  findSubmissionByReference,
  isResubmittedBy
} from '../previous-submissions/reported-months.js'

export const REPLACE_HEADING_PREFIX = 'You have already submitted a report for'
export const RESUBMIT_HEADING_PREFIX = 'Submit your report again for'
export const CONTINUE_TEXT = 'Continue'
export const CANCEL_TEXT = 'Cancel'
export const REPLACE_WARNING =
  'If you continue, the data in the report you submit now will replace the data in that report. This cannot be undone.'

const SUBMITTED_ON_FORMAT = 'd MMMM yyyy'

// The file name of a report built from the web form (see
// animalHealthRegulationsFileName in animal-health-regulations-workbook.js)
const WEB_FORM_FILE_NAME = /-animal-health-regulations\.xlsx$/i

const FIRST_ENTRY_PAGE_PATH = webFormDefinition.pages.find(
  (page) => page.controller === 'ReportEntryPageController'
)?.path

/**
 * Whether a submitted report was typed into the report type's web form
 * rather than uploaded as a file
 * @param {{ webFormSlug?: string }} reportType - an entry of the report type registry
 * @param {{ fileName: string | null }} submission - from the submission history
 */
export function isWebFormSubmission(reportType, submission) {
  return (
    Boolean(reportType.webFormSlug) &&
    WEB_FORM_FILE_NAME.test(submission.fileName ?? '')
  )
}

function isWebFormJourney(reportType, slug) {
  return Boolean(reportType.webFormSlug) && reportType.webFormSlug === slug
}

/**
 * What the screen says about the report already submitted for the month,
 * the report being submitted again, and a saved web form report the
 * replacement would discard
 */
function viewOf({
  reportType,
  monthYear,
  replaced,
  resubmitted,
  draft,
  formAction,
  backHref
}) {
  return {
    pageTitle: `${replaced ? REPLACE_HEADING_PREFIX : RESUBMIT_HEADING_PREFIX} ${monthYear}`,
    heading: `${replaced ? REPLACE_HEADING_PREFIX : RESUBMIT_HEADING_PREFIX} ${monthYear}`,
    caption: reportType.title,
    replaced: replaced && {
      referenceNumber: replaced.referenceNumber,
      submittedOn: replaced.submittedAt
        ? formatDate(replaced.submittedAt, SUBMITTED_ON_FORMAT)
        : null
    },
    replaceWarning: REPLACE_WARNING,
    resubmitted: !replaced && resubmitted,
    draftDescription: draft ? describeWebFormDraft(draft) : null,
    formAction,
    continueText: CONTINUE_TEXT,
    cancelText: CANCEL_TEXT,
    backLink: { text: 'Back', href: backHref }
  }
}

function isConfirmed(request) {
  return request.payload?.confirm === 'true'
}

/**
 * The report type a journey slug belongs to, or a 404
 * @param {string} slug - the `slug` route parameter
 */
function reportTypeOfJourney(slug) {
  const reportType = reportTypesBySlug.get(slug)

  if (!reportType) {
    throw Boom.notFound()
  }

  return reportType
}

/**
 * A change link's return URL, kept when it is a page of the same journey
 * @param {import('@hapi/hapi').Request} request
 * @param {string} slug - the journey slug
 */
function returnUrlOf(request, slug) {
  const { returnUrl } = request.query ?? {}

  return typeof returnUrl === 'string' && returnUrl.startsWith(`/${slug}/`)
    ? returnUrl
    : null
}

/**
 * Where the journey goes on once the replacement is confirmed: the upload
 * page, which turns away a file named for another month, or for the web
 * form back where the change came from, or where the report picks up
 */
function onwardPath(request, reportType, slug, state) {
  if (!isWebFormJourney(reportType, slug)) {
    return `/${slug}${FILES_UPLOAD_PATH}`
  }

  return returnUrlOf(request, slug) ?? webFormResumePath(reportType, state)
}

/**
 * The journey's state, and the report already submitted for the month in
 * it, or a response when there is nothing to confirm: no month yet, the
 * replacement already confirmed, or no report to replace.
 */
async function journeyReplacement(request, h) {
  const { slug } = request.params
  const reportType = reportTypeOfJourney(slug)
  const state = await getJourneyState(request, slug)
  const reportDate = reportDateFromState(state)
  const monthYear = reportMonthYearLabel(reportDate)

  if (!monthYear) {
    return { response: h.redirect(`/${slug}`) }
  }

  if (isConfirmedFor(state)) {
    return {
      response: h.redirect(onwardPath(request, reportType, slug, state))
    }
  }

  const replaced = await findReplacedSubmission(request, reportType, reportDate)

  if (!replaced) {
    return {
      response: h.redirect(onwardPath(request, reportType, slug, state))
    }
  }

  return { reportType, slug, state, reportDate, monthYear, replaced }
}

/**
 * "You have already submitted a report for August 2026": reached from the
 * report date page of a journey when the lab has a report for that month
 * still being processed or accepted. Continue confirms that the report
 * being made replaces it; Cancel leaves for Submission Welcome, dropping
 * the month entered so the journey asks for it again.
 */
export const replaceReportGetController = {
  async handler(request, h) {
    const found = await journeyReplacement(request, h)

    if (found.response) {
      return found.response
    }

    const { reportType, slug, monthYear, replaced } = found
    const returnUrl = returnUrlOf(request, slug)
    const formAction = returnUrl
      ? `${replaceReportPath(slug)}?returnUrl=${encodeURIComponent(returnUrl)}`
      : replaceReportPath(slug)

    return h.view(
      'replace-report/index',
      viewOf({
        reportType,
        monthYear,
        replaced,
        formAction,
        backHref: `/${slug}`
      })
    )
  }
}

export const replaceReportPostController = {
  async handler(request, h) {
    const found = await journeyReplacement(request, h)

    if (found.response) {
      return found.response
    }

    const { reportType, slug, state, reportDate, replaced } = found

    if (!isConfirmed(request)) {
      await setJourneyState(request, slug, withoutReportDate(state))

      return h.redirect(POST_SIGN_IN_PATH)
    }

    const confirmed = {
      ...state,
      [RESUBMISSION_KEY]: {
        ...resubmissionOf(state),
        reportMonth: reportMonthOf(reportDate),
        replaces: replaced.referenceNumber
      }
    }

    await setJourneyState(request, slug, confirmed)
    request.logger.info(
      {
        userId: request.auth.credentials?.user?.id,
        organisationId: request.auth.credentials?.user?.organisationId,
        form: slug,
        replaces: replaced.referenceNumber
      },
      'Replacement of a submitted report confirmed'
    )

    return h.redirect(onwardPath(request, reportType, slug, confirmed))
  }
}

/**
 * The report type, the report to submit again and its month, and the
 * report already holding that month's data, or a response when the report
 * cannot be submitted again from here.
 */
async function resubmission(request, h) {
  const { slug, referenceNumber } = request.params
  const reportType = reportTypesBySlug.get(slug)

  // The upload journey's slug names the report type; diagnostic tests are
  // not a report type and are updated their own way. Access to the report
  // type, and to Animal Health Regulations before the lab's diagnostic
  // tests are accepted, is checked for every route with a `slug` (see
  // restrictReportJourneys and requireDiagnosticTestsFirst).
  if (reportType?.slug !== slug) {
    throw Boom.notFound()
  }

  let submission

  try {
    submission = await findSubmissionByReference(
      request,
      reportType,
      referenceNumber
    )
  } catch {
    throw Boom.serverUnavailable('Submission history could not be read')
  }

  if (!submission || !RESUBMITTABLE_STATUSES.has(submission.status)) {
    throw Boom.notFound()
  }

  const reportDate = reportDateFromLabel(submission.reportMonthYear)

  // Without a month known, the report is made again from the start
  if (!reportDate) {
    return {
      response: h.redirect(
        reportType.webFormSlug ? howToReportPath(reportType) : `/${slug}`
      )
    }
  }

  const replaced = await findReplacedSubmission(request, reportType, reportDate)

  // Only the month's current report is submitted again; one a newer report
  // has replaced shows as Resubmitted, without the link
  if (isResubmittedBy(submission, replaced)) {
    throw Boom.notFound()
  }

  const isWebForm = isWebFormSubmission(reportType, submission)

  return {
    reportType,
    submission,
    reportDate,
    isWebForm,
    monthYear: reportMonthYearLabel(reportDate),
    replaced,
    draft: isWebForm ? await getWebFormDraft(request, reportType) : null
  }
}

/**
 * Resubmit on the previous submissions page: the same confirmation, for a
 * report the lab submitted, accepted or rejected. Continue submits a report
 * for its month again the way it was made: an uploaded report goes to the
 * upload page with the month already answered, a web form report goes
 * through every entry of the report submitted, each page filled in, the
 * month already answered. Cancel leaves for Submission Welcome.
 */
export const resubmitGetController = {
  async handler(request, h) {
    const found = await resubmission(request, h)

    if (found.response) {
      return found.response
    }

    return h.view(
      'replace-report/index',
      viewOf({
        ...found,
        resubmitted: {
          referenceNumber: found.submission.referenceNumber
        },
        formAction: request.path,
        backHref: PREVIOUS_SUBMISSIONS_PATH
      })
    )
  }
}

export const resubmitPostController = {
  async handler(request, h) {
    const found = await resubmission(request, h)

    if (found.response) {
      return found.response
    }

    if (!isConfirmed(request)) {
      return h.redirect(POST_SIGN_IN_PATH)
    }

    const { reportType, submission, reportDate, isWebForm, replaced } = found
    const marker = {
      reportMonth: reportMonthOf(reportDate),
      replaces: replaced?.referenceNumber ?? null
    }
    const reportDateState = reportDateStateOf(marker.reportMonth)

    request.logger.info(
      {
        userId: request.auth.credentials?.user?.id,
        organisationId: request.auth.credentials?.user?.organisationId,
        referenceNumber: submission.referenceNumber,
        replaces: marker.replaces,
        webForm: isWebForm
      },
      'Report to be submitted again'
    )

    if (!isWebForm) {
      await setJourneyState(request, reportType.slug, {
        ...reportDateState,
        [RESUBMISSION_KEY]: marker
      })

      return h.redirect(`/${reportType.slug}${FILES_UPLOAD_PATH}`)
    }

    const entries = await loadPreviousWebFormEntries(
      request,
      reportType,
      submission.referenceNumber
    )

    await setJourneyState(request, reportType.webFormSlug, {
      ...reportDateState,
      entries: entries ?? [],
      [RESUBMISSION_KEY]: {
        ...marker,
        walkthrough: true,
        ...(entries ? {} : { entriesUnavailable: true })
      }
    })

    const [first] = entries ?? []
    const firstEntryPath = first
      ? `${FIRST_ENTRY_PAGE_PATH}/${first.itemId}`
      : FIRST_ENTRY_PAGE_PATH

    return h.redirect(`/${reportType.webFormSlug}${firstEntryPath}`)
  }
}
