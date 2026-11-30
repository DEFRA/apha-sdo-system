import { config } from '#/config/config.js'
import { uploadSubmissionJson } from '#/server/forms/services/output-service.js'
import { recordPendingSubmission } from '#/server/routes/previous-submissions/pending-submissions.js'
import { azureStorageService } from '#/server/upload/services/azure-storage-service.js'
import { XLSX_CONTENT_TYPE } from './diagnostic-tests-workbook.js'

/**
 * Delivers a diagnostic tests declaration the way the report journeys'
 * output service delivers a report (see
 * src/server/forms/services/output-service.js): the filled-in workbook goes
 * to the Azure container as {referenceNumber}/{fileName}, the name the
 * record carries, and the record alongside it as
 * {referenceNumber}/submission.json. The workbook goes first, so a record is
 * never written without the file it names. Once delivered, it is kept as
 * just submitted for the lab's submission history until the API returns it
 * (see src/server/routes/previous-submissions/pending-submissions.js). When
 * Azure storage is not enabled, the submission is only logged.
 * @param {object} options
 * @param {import('@hapi/hapi').Request} options.request
 * @param {{ referenceNumber: string, fileName: string }} options.submission - the record (see buildDiagnosticTestsSubmission)
 * @param {Buffer} options.workbook - the filled-in workbook (see buildDiagnosticTestsWorkbook)
 */
export async function deliverDiagnosticTestsSubmission({
  request,
  submission,
  workbook
}) {
  const { referenceNumber, fileName } = submission
  const { logger } = request

  logger.info({ submission }, 'Diagnostic tests submission received')

  if (!config.get('azure.storage.enabled')) {
    return
  }

  await azureStorageService.uploadFile(
    `${referenceNumber}-diagnostic-tests`,
    workbook,
    {
      blobPrefix: referenceNumber,
      originalName: fileName,
      contentType: XLSX_CONTENT_TYPE,
      type: 'file',
      referenceNumber
    }
  )

  await uploadSubmissionJson(submission)

  logger.info(
    { referenceNumber, fileName },
    'Submission delivered to Azure Blob Storage'
  )

  await recordPendingSubmission(request, submission)
}
