import { FileUploadPageController } from '@defra/forms-engine-plugin/controllers/FileUploadPageController.js'
import { getCacheService } from '@defra/forms-engine-plugin/engine/helpers.js'

import { confirmedResubmissionOf } from '../services/resubmission-state.js'
import {
  expectedReportFileName,
  partitionFilesByName,
  reportDateFromState,
  reportFileNameErrorText,
  reportMonthYearLabel,
  uploadedFileName
} from '../validation/report-file-name.js'

// Shown in place of the upload button once the report's one file is attached
export const MAX_FILES_TEXT =
  'Maximum number of files is 1. Remove the uploaded file to upload a different one.'

/**
 * Upload page for a report submission. Files are uploaded by the browser
 * straight to the cdp-uploader, so the only point at which this service sees a
 * file name is when the engine adds the scanned file to state in getState().
 * That is where a file whose name does not include the report date gets turned
 * away, the same way the engine turns away files that carry a virus or the
 * wrong type.
 *
 * rejectMisnamedFiles is also called by the report date and summary pages, so
 * a file cannot survive a change of report date or reach the output service by
 * another route.
 *
 * Rendered with report-file-upload.html, the engine's upload page worded for
 * a report's single file.
 */
export class ReportFileUploadPageController extends FileUploadPageController {
  constructor(model, pageDef) {
    super(model, pageDef)
    this.viewName = 'report-file-upload'
  }

  async getState(request) {
    const state = await super.getState(request)

    const result = await this.rejectMisnamedFiles(request, state)

    if (!result.rejected.length) {
      return result.state
    }

    // Turning a file away frees its upload slot, but the engine allocated
    // upload slots before the rejection: with the page full it had stored no
    // upload for the form to post to, and left like that the page renders
    // "You have reached the maximum number of files" over an upload form the
    // user cannot use. Fetching the state again makes the engine see the
    // freed slot and initiate a fresh upload.
    return super.getState(request)
  }

  /**
   * Removes any uploaded file whose name does not include the report date and
   * flashes a GOV.UK error for each. Returns the files that were turned away so
   * callers can decide where to send the user.
   * @param {object} request - the hapi request
   * @param {object} state - the form state
   */
  async rejectMisnamedFiles(request, state) {
    const reportDate = reportDateFromState(state)
    const expected = expectedReportFileName(reportDate)

    if (!expected) {
      return { state, rejected: [] }
    }

    const { kept, rejected } = partitionFilesByName(
      this.getFilesFromState(state),
      reportDate
    )

    if (!rejected.length) {
      return { state, rejected }
    }

    const uploadState = state.upload?.[this.path]

    if (uploadState) {
      uploadState.files = kept
    }

    state[this.fileUpload.name] = kept

    // setState rather than mergeState: lodash merge cannot shrink an array, so
    // a merged update would leave the rejected files behind.
    await this.setState(request, state)

    flashErrors(
      request,
      this.fileUpload.name,
      rejected.map((file) =>
        reportFileNameErrorText(uploadedFileName(file), expected)
      )
    )

    return { state, rejected }
  }

  getViewModel(request, context, translator) {
    const viewModel = super.getViewModel(request, context, translator)
    const expected = expectedReportFileName(reportDateFromState(context?.state))
    const { formComponent } = viewModel

    // Tell users the naming rule before they choose a file, not just after.
    // Two lines: the date-specific name first, then the accepted file types.
    if (expected && formComponent) {
      const existingHint =
        formComponent.model.hint?.html ?? formComponent.model.hint?.text

      formComponent.model = {
        ...formComponent.model,
        hint: {
          html: [
            `The name of your file must include the year and month that your report covers in figures and a hyphen, for example: ‘Report-${expected}.xlsx’.`,
            existingHint
          ]
            .filter(Boolean)
            .join('<br>')
        }
      }
    }

    const resubmission = resubmissionContentOf(context?.state)

    return {
      ...viewModel,
      ...(resubmission ? { pageTitle: resubmission.heading } : {}),
      maxFilesText: MAX_FILES_TEXT,
      resubmissionText: resubmission?.text ?? null
    }
  }
}

/**
 * How the upload page names a resubmission, once the user has confirmed
 * replacing the report for the month (see src/server/routes/replace-report):
 * a heading naming the month, and a line naming the report the file
 * replaces. Null for any other report, or once the month is changed.
 * @param {object} [state] - the form state
 * @returns {{ heading: string, text: string } | null}
 */
export function resubmissionContentOf(state) {
  const marker = confirmedResubmissionOf(state)
  const monthYear = reportMonthYearLabel(reportDateFromState(state))

  if (!marker || !monthYear) {
    return null
  }

  return {
    heading: `Resubmit your report for ${monthYear}`,
    text: marker.replaces
      ? `This is a resubmission for ${monthYear}. The data in the file you upload will replace all the data in report ${marker.replaces}.`
      : `This is a resubmission for ${monthYear}.`
  }
}

/**
 * Flashes errors against the upload component, which renders them in the error
 * summary and beside the component itself. Adds to the errors the engine has
 * already flashed this request (a virus in the same batch, say) rather than
 * replacing them, because only the first flashed message is ever read back.
 */
function flashErrors(request, name, messages) {
  const cacheService = getCacheService(request.server)
  const flashed = cacheService.getFlash(request)?.errors ?? []

  const errors = messages.map((text) => ({
    path: [name],
    href: `#${name}`,
    name,
    text
  }))

  cacheService.setFlash(request, { errors: flashed.concat(errors) })
}

/**
 * The upload page of a report journey, so the pages either side of it can
 * re-apply the file name rule.
 * @param {{ pages?: object[] }} model - the form model
 */
export function findReportFileUploadPage(model) {
  return model?.pages?.find(
    (page) => page instanceof ReportFileUploadPageController
  )
}
