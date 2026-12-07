/**
 * A report that replaces one the lab has already submitted for its month.
 *
 * Once the user has confirmed replacing that report (see
 * src/server/routes/replace-report), the journey's form state carries a
 * marker beside the engine's own `$$__referenceNumber`:
 *
 *   state['$$__resubmission'] = {
 *     reportMonth,  // 'YYYY-MM', the month the replacement was confirmed for
 *     replaces,     // the reference of the report replaced, or null
 *     walkthrough   // web form only: every entry's pages are being gone through
 *   }
 *
 * The marker never reaches submission.json: the output service reads the
 * summary's answers, not state.
 *
 * The confirmation screen and Resubmit are outside the journey, so this
 * module also reads and writes a journey's state from there, keyed as the
 * engine keys it: by the journey slug in the request's `slug` parameter.
 */

// Import order matters here. The engine's modules form a cycle through its
// component barrel, so report-entries.js, which pulls the components in
// first, has to be evaluated before the engine's helpers.
import '../controllers/report-entries.js'
import { getCacheService } from '@defra/forms-engine-plugin/engine/helpers.js'

import {
  expectedReportFileName,
  reportDateFromState
} from '../validation/report-file-name.js'

export const RESUBMISSION_KEY = '$$__resubmission'

const REPORT_DATE_KEYS = ['reportDate__month', 'reportDate__year']

/**
 * Where a journey asks the user to confirm replacing the report already
 * submitted for the month they entered.
 * @param {string} slug - the journey slug
 */
export function replaceReportPath(slug) {
  return `/${slug}/replace-report`
}

/**
 * Where the previous submissions page sends a report to be submitted again.
 * @param {{ slug: string }} reportType - an entry of the report type registry
 * @param {string} referenceNumber - the report's reference
 */
export function resubmitPath(reportType, referenceNumber) {
  return `/${reportType.slug}/resubmit/${encodeURIComponent(referenceNumber)}`
}

/**
 * The resubmission marker in form state, or null when there is none.
 * @param {object} [state] - the form state
 * @returns {{ reportMonth: string, replaces: string | null, walkthrough?: boolean } | null}
 */
export function resubmissionOf(state) {
  const marker = state?.[RESUBMISSION_KEY]

  return marker !== null &&
    typeof marker === 'object' &&
    typeof marker.reportMonth === 'string'
    ? marker
    : null
}

/**
 * '2026-08': a report date as the marker holds it, or undefined when the date
 * is missing or unusable.
 * @param {{ month?: number|string, year?: number|string }} [reportDate] - the report date from form state
 */
export function reportMonthOf(reportDate) {
  return expectedReportFileName(reportDate)
}

/**
 * Whether the user has confirmed replacing the report for the month the
 * state's report date names.
 * @param {object} [state] - the form state
 */
export function isConfirmedFor(state) {
  const month = reportMonthOf(reportDateFromState(state))

  return Boolean(month) && resubmissionOf(state)?.reportMonth === month
}

/**
 * The marker of a replacement confirmed for the state's report date, or
 * null: the report being made is a resubmission for that month.
 * @param {object} [state] - the form state
 */
export function confirmedResubmissionOf(state) {
  return isConfirmedFor(state) ? resubmissionOf(state) : null
}

/**
 * A report date as the MonthYearField holds it in state
 * @param {string} reportMonth - 'YYYY-MM'
 */
export function reportDateStateOf(reportMonth) {
  const [year, month] = reportMonth.split('-').map(Number)

  return { reportDate__month: month, reportDate__year: year }
}

/**
 * The state without the marker
 * @param {object} [state] - the form state
 */
export function withoutResubmission(state = {}) {
  const rest = { ...state }

  delete rest[RESUBMISSION_KEY]

  return rest
}

/**
 * The state without the report date and the marker, so a journey picked up
 * again asks for the month, and the confirmation, again.
 * @param {object} [state] - the form state
 */
export function withoutReportDate(state = {}) {
  const rest = { ...state }

  for (const key of [...REPORT_DATE_KEYS, RESUBMISSION_KEY]) {
    delete rest[key]
  }

  return rest
}

/**
 * The request as the engine's cache service would see it for the journey:
 * the same session and user, with the journey's slug.
 * @param {import('@hapi/hapi').Request} request
 * @param {string} slug - the journey slug
 */
function journeyRequest(request, slug) {
  if (request.params?.slug === slug && !request.params?.state) {
    return request
  }

  return Object.create(request, {
    params: { value: { slug }, enumerable: true }
  })
}

/**
 * A journey's form state, read from outside the journey
 * @param {import('@hapi/hapi').Request} request
 * @param {string} slug - the journey slug
 */
export function getJourneyState(request, slug) {
  return getCacheService(request.server).getState(journeyRequest(request, slug))
}

/**
 * Replaces a journey's form state from outside the journey
 * @param {import('@hapi/hapi').Request} request
 * @param {string} slug - the journey slug
 * @param {object} state - the form state
 */
export function setJourneyState(request, slug, state) {
  // The engine keys an upload journey's state by the session id, which
  // only lasts beyond this request once the session is saved
  request.yar?.touch?.()

  return getCacheService(request.server).setState(
    journeyRequest(request, slug),
    state
  )
}
