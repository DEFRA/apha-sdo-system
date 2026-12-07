import Joi from 'joi'
import escapeHtml from 'lodash/escape.js'

import { config } from '#/config/config.js'
import { formatDate } from '#/config/nunjucks/filters/format-date.js'
import { getAllowedSubmissionTypes } from '#/server/auth/report-access.js'
import {
  reportTypesByCode,
  submissionTypes
} from '#/server/forms/report-types.js'
import { resubmitPath } from '#/server/forms/services/resubmission-state.js'
import {
  RESUBMITTABLE_STATUSES,
  resubmittedReferencesOf
} from './reported-months.js'
import { SUBMISSION_STATUS, getSubmissionPage } from './submission-history.js'

export const PREVIOUS_SUBMISSIONS_PATH = '/previous-submissions'
export const PREVIOUS_SUBMISSIONS_TITLE = 'Previous submissions'

export const NO_SUBMISSIONS_TEXT = 'You have not submitted any reports yet.'
export const NO_REPORTS_ON_PAGE_TEXT = 'There are no reports on this page.'
export const SUBMISSIONS_UNAVAILABLE_TEXT =
  'Your submissions cannot be shown at the moment. Try again later.'

// Far beyond any lab's history; keeps the page a number the API accepts
const MAX_PAGE = 10000

const ALL_SUBMISSIONS_KEY = 'all'
const ALL_SUBMISSIONS_LABEL = 'All submissions'

const SUBMITTED_ON_FORMAT = 'dd/MM/yyyy'
const NOT_KNOWN_TEXT = 'Not known'
const TABLE_CLASS = 'app-submissions-table'
const FILE_NAME_CELL_CLASS = 'app-submissions-table__file-name'

// Shown in place of the pipeline's status once a newer report for the same
// month has replaced the report (see resubmittedReferencesOf)
const RESUBMITTED_STATUS = 'resubmitted'

// GOV.UK tag colours as the Design System's examples use them: blue for
// waiting on someone else, green for done, red for turned down, yellow for
// no longer current
const STATUS_TAGS = {
  [SUBMISSION_STATUS.PROCESSING]: { text: 'Processing', colour: 'blue' },
  [SUBMISSION_STATUS.ACCEPTED]: { text: 'Accepted', colour: 'green' },
  [SUBMISSION_STATUS.REJECTED]: { text: 'Rejected', colour: 'red' },
  [RESUBMITTED_STATUS]: { text: 'Resubmitted', colour: 'yellow' }
}

// Only reports are resubmitted from here, and only the month's current
// one. The diagnostic tests are only ever submitted through "Update your
// diagnostic tests in use".
function isResubmittable(submission, status) {
  return (
    reportTypesByCode.has(submission.reportType.code) &&
    RESUBMITTABLE_STATUSES.has(status)
  )
}

/**
 * "Bat rabies", "Reportable diseases monthly": a report type's title without
 * the trailing "report", short enough for a tab.
 * @param {{ title: string }} submissionType - an entry of submissionTypes
 */
function tabLabelOf(submissionType) {
  return submissionType.title.replace(/ report$/, '')
}

// The uploaded file's name or, for a web form report or the diagnostic
// tests, the name of the workbook built from what was typed in
function fileNameCell(submission) {
  return submission.fileName
    ? { text: submission.fileName, classes: FILE_NAME_CELL_CLASS }
    : { text: NOT_KNOWN_TEXT }
}

function submittedCell(submission) {
  return {
    text: submission.submittedAt
      ? formatDate(submission.submittedAt, SUBMITTED_ON_FORMAT)
      : NOT_KNOWN_TEXT
  }
}

function statusCell(status) {
  const tag = STATUS_TAGS[status]

  return {
    html: `<strong class="govuk-tag govuk-tag--${tag.colour}">${tag.text}</strong>`
  }
}

// Resubmit opens the confirmation of submitting the report again (see
// src/server/routes/replace-report). The link names its report for screen
// reader users, who may hear it without the rest of the row. A report still
// processing has nothing to correct yet.
function actionsCell(submission, status) {
  if (!isResubmittable(submission, status)) {
    return { text: '' }
  }

  const href = resubmitPath(submission.reportType, submission.referenceNumber)

  return {
    html: `<a class="govuk-link govuk-link--no-visited-state" href="${escapeHtml(href)}">Resubmit<span class="govuk-visually-hidden"> report ${escapeHtml(submission.referenceNumber)}</span></a>`
  }
}

/**
 * A GOV.UK table of one page of submissions, one line each. The type
 * column, by code (BR, AHR, DT), is only needed where submissions of more
 * than one type are listed together. Reports that are accepted or rejected
 * can be resubmitted, until a newer report for their month replaces them;
 * a table of the diagnostic tests alone has no Actions column.
 * @param {object[]} submissions - one page, newest first
 * @param {{ showReportType: boolean, showActions: boolean, resubmitted: Set<string> }} options
 */
function buildTable(submissions, { showReportType, showActions, resubmitted }) {
  const statusOf = (submission) =>
    resubmitted.has(submission.referenceNumber)
      ? RESUBMITTED_STATUS
      : submission.status

  return {
    classes: TABLE_CLASS,
    head: [
      { text: 'Period' },
      ...(showReportType ? [{ text: 'Type' }] : []),
      { text: 'Submitted' },
      { text: 'File name' },
      { text: 'Reference' },
      { text: 'Status' },
      ...(showActions ? [{ text: 'Actions' }] : [])
    ],
    rows: submissions.map((submission) => [
      { text: submission.reportMonthYear ?? NOT_KNOWN_TEXT },
      ...(showReportType ? [{ text: submission.reportType.code }] : []),
      submittedCell(submission),
      fileNameCell(submission),
      { text: submission.referenceNumber },
      statusCell(statusOf(submission)),
      ...(showActions ? [actionsCell(submission, statusOf(submission))] : [])
    ])
  }
}

/**
 * Previous and next links, without page numbers: the API does not give the
 * number of pages. Null for a single page.
 */
function buildPagination(hrefOf, { page, hasNextPage }, label) {
  if (page <= 1 && !hasNextPage) {
    return null
  }

  return {
    landmarkLabel: label,
    ...(page > 1 ? { previous: { href: hrefOf(page - 1) } } : {}),
    ...(hasNextPage ? { next: { href: hrefOf(page + 1) } } : {})
  }
}

function submissionTypeListing(submissionType) {
  return {
    key: submissionType.slug,
    label: tabLabelOf(submissionType),
    heading: `${submissionType.title}s`,
    reportTypes: [submissionType],
    showReportType: false,
    emptyText: `You have not submitted any ${submissionType.title}s yet.`,
    ...submissionType.history
  }
}

/**
 * What each panel lists: one submission type each and, for a user who
 * holds more than one, every submission together, first.
 */
function listingsOf(allowedSubmissionTypes) {
  const byType = allowedSubmissionTypes.map(submissionTypeListing)

  if (allowedSubmissionTypes.length < 2) {
    return byType
  }

  return [
    {
      key: ALL_SUBMISSIONS_KEY,
      label: ALL_SUBMISSIONS_LABEL,
      heading: ALL_SUBMISSIONS_LABEL,
      reportTypes: allowedSubmissionTypes,
      showReportType: true,
      emptyText: NO_SUBMISSIONS_TEXT
    },
    ...byType
  ]
}

/**
 * A listing's reports, a page at a time. A page link names the listing,
 * so only its panel moves to that page, and the panel's ID, so the tabs
 * open on it. `isEmpty` when the lab has submitted none; a panel whose
 * reports could not be read says so instead.
 */
async function submissionsPanel(request, listing, page) {
  const id = `${listing.key}-submissions`
  const panel = { id, label: listing.label, heading: listing.heading }

  let result

  try {
    result = await getSubmissionPage(request, listing.reportTypes, { page })
  } catch {
    return { ...panel, isEmpty: false, text: SUBMISSIONS_UNAVAILABLE_TEXT }
  }

  const { submissions } = result
  const hrefOf = (number) =>
    `${PREVIOUS_SUBMISSIONS_PATH}?type=${listing.key}&page=${number}#${id}`
  const newer = submissions.length
    ? await submissionsBefore(request, listing.reportTypes, page)
    : []

  return {
    ...panel,
    isEmpty: page === 1 && submissions.length === 0,
    table: submissions.length
      ? buildTable(submissions, {
          showReportType: listing.showReportType,
          showActions: listing.reportTypes.some(({ code }) =>
            reportTypesByCode.has(code)
          ),
          resubmitted: resubmittedReferencesOf([...newer, ...submissions])
        })
      : null,
    text: submissions.length ? null : emptyTextOf(listing.emptyText, page),
    pagination: buildPagination(hrefOf, result, `${listing.heading} pages`)
  }
}

/**
 * The submissions on the pages before this one, newest first: the reports
 * that may have replaced one on this page. Up to
 * `submissionHistoryApi.maxScanPages` of them are read; when they cannot
 * be, only the page itself is looked at.
 */
async function submissionsBefore(request, reportTypes, page) {
  const pages = Math.min(
    page - 1,
    config.get('submissionHistoryApi.maxScanPages')
  )

  try {
    const earlier = await Promise.all(
      Array.from({ length: pages }, (_, index) =>
        getSubmissionPage(request, reportTypes, { page: index + 1 })
      )
    )

    return earlier.flatMap(({ submissions }) => submissions)
  } catch {
    return []
  }
}

function emptyTextOf(emptyText, page) {
  return page > 1 ? NO_REPORTS_ON_PAGE_TEXT : emptyText
}

/**
 * "Previous submissions": what the user's lab has submitted, newest first,
 * for the report types the user holds and, with Animal Health Regulations,
 * the diagnostic tests. Reached from Submission Welcome. A user who holds
 * more than one switches between all of them and each type's on GOV.UK
 * tabs. `?type={all or slug}&page={n}` pages through one of them; a query
 * that is not one is dropped. Without anything to show, it says so instead.
 */
export const previousSubmissionsGetController = {
  options: {
    validate: {
      query: Joi.object({
        type: Joi.string().valid(
          ALL_SUBMISSIONS_KEY,
          ...submissionTypes.map(({ slug }) => slug)
        ),
        page: Joi.number().integer().min(1).max(MAX_PAGE).default(1)
      }).unknown(true),
      failAction(_request, h) {
        return h.redirect(PREVIOUS_SUBMISSIONS_PATH).takeover()
      }
    }
  },
  async handler(request, h) {
    const { type, page } = request.query
    const panels = await Promise.all(
      listingsOf(getAllowedSubmissionTypes(request.auth.credentials?.user)).map(
        (listing) =>
          submissionsPanel(request, listing, listing.key === type ? page : 1)
      )
    )
    const hasSubmissions = panels.some((panel) => !panel.isEmpty)

    return h.view('previous-submissions/index', {
      pageTitle: PREVIOUS_SUBMISSIONS_TITLE,
      panels: hasSubmissions ? panels : [],
      showTabs: hasSubmissions && panels.length > 1,
      noSubmissionsText: hasSubmissions ? null : NO_SUBMISSIONS_TEXT
    })
  }
}
