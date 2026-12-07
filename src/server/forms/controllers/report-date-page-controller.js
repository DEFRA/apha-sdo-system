import { NoFutureDatesPageController } from './no-future-dates-page-controller.js'
import { findReportFileUploadPage } from './report-file-upload-page-controller.js'
import { redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'

import { POST_SIGN_IN_PATH } from '#/server/auth/auth-constants.js'
import { statusCodes } from '#/server/common/constants/status-codes.js'
import {
  howToReportPath,
  reportTypesBySlug
} from '#/server/forms/report-types.js'
import { findReplacedSubmission } from '#/server/routes/previous-submissions/reported-months.js'
import {
  isConfirmedFor,
  replaceReportPath,
  resubmissionOf,
  withoutResubmission
} from '../services/resubmission-state.js'
import { reportDateFromState } from '../validation/report-file-name.js'

const SAVE_AND_EXIT = 'save-and-exit'

/**
 * Where Back goes from a reporting period page when the journey has no
 * earlier page: the "how would you like to report" screen for a report type
 * that offers one, and Submission Welcome otherwise.
 * @param {string} [slug] - the journey slug, the form model's base path
 */
export function reportingPeriodBackHref(slug) {
  const reportType = reportTypesBySlug.get(slug)

  return reportType?.webFormSlug
    ? howToReportPath(reportType)
    : POST_SIGN_IN_PATH
}

/**
 * Where the user confirms replacing the report the lab has already submitted
 * for the month in state, or null when there is nothing to confirm: no such
 * report, or the replacement is already confirmed for that month.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ basePath?: string }} model - the form model
 * @param {object} state - the form state
 * @param {string} [returnUrl] - a change link's return URL, carried along
 */
export async function unconfirmedReplacementPath(
  request,
  model,
  state,
  returnUrl
) {
  const slug = model?.basePath
  const reportType = reportTypesBySlug.get(slug)

  if (!reportType || isConfirmedFor(state)) {
    return null
  }

  const replaced = await findReplacedSubmission(
    request,
    reportType,
    reportDateFromState(state)
  )

  if (!replaced) {
    return null
  }

  const path = replaceReportPath(slug)

  return returnUrl ? redirectPath(path, { returnUrl }) : path
}

/**
 * Report date page. A report cannot cover a month that has not started yet.
 *
 * A month the lab has already submitted a report for, still being processed
 * or accepted, sends the user to confirm replacing it (see
 * src/server/routes/replace-report) before the journey goes on. A
 * replacement confirmed for another month no longer holds once the date
 * changes, so it is dropped.
 *
 * Changing the date from a "Check your answers" change link would otherwise
 * return the user straight to the summary, leaving a file named after the old
 * date attached to the report. So once the new date is saved, any file it
 * invalidates is turned away and the user is sent to the upload page to upload
 * a correctly named one.
 */
export class ReportDatePageController extends NoFutureDatesPageController {
  /**
   * The engine only links back to an earlier page of the journey. A reporting
   * period page is the first page, so Back returns to wherever the journey
   * was opened from. A change link from check your answers still wins.
   */
  getBackLink(request, context, t) {
    return (
      super.getBackLink(request, context, t) ?? {
        text: t('common.back'),
        href: reportingPeriodBackHref(this.model.basePath)
      }
    )
  }

  makePostRouteHandler() {
    const handler = super.makePostRouteHandler()

    return async (request, context, h) => {
      const response = await handler(request, context, h)

      // The default handler only saves the new date once it validates, and
      // save-and-exit takes the user out of the journey entirely
      if (
        context.errors?.length ||
        context.isForceAccess ||
        request.payload?.action === SAVE_AND_EXIT
      ) {
        return response
      }

      if (resubmissionOf(context.state) && !isConfirmedFor(context.state)) {
        context.state = withoutResubmission(context.state)
        await this.setState(request, context.state)
      }

      const replacePath = await unconfirmedReplacementPath(
        request,
        this.model,
        context.state,
        request.query?.returnUrl
      )

      // The upload page turns away a file the new date invalidates when the
      // user gets there
      if (replacePath) {
        return h.redirect(replacePath).code(statusCodes.seeOther)
      }

      const uploadPage = findReportFileUploadPage(this.model)

      if (!uploadPage) {
        return response
      }

      const { rejected } = await uploadPage.rejectMisnamedFiles(
        request,
        context.state
      )

      if (!rejected.length) {
        return response
      }

      // Not proceed(), which prefers the returnUrl of a change link over the
      // path it is given and would send the user back to the summary
      return h.redirect(uploadPage.href).code(statusCodes.seeOther)
    }
  }
}
