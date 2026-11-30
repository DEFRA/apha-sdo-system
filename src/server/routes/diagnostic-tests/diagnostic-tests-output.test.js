import { config } from '#/config/config.js'
import { recordPendingSubmission } from '#/server/routes/previous-submissions/pending-submissions.js'
import { azureStorageService } from '#/server/upload/services/azure-storage-service.js'
import { deliverDiagnosticTestsSubmission } from './diagnostic-tests-output.js'
import {
  XLSX_CONTENT_TYPE,
  diagnosticTestsFileName
} from './diagnostic-tests-workbook.js'

vi.mock('#/server/upload/services/azure-storage-service.js', () => ({
  azureStorageService: { uploadFile: vi.fn() }
}))
vi.mock('#/server/routes/previous-submissions/pending-submissions.js', () => ({
  recordPendingSubmission: vi.fn()
}))

const FILE_NAME = diagnosticTestsFileName('REF-1')

const submission = {
  referenceNumber: 'REF-1',
  form: 'diagnostic-tests',
  processName: 'DT',
  userId: 'entra-oid',
  organisationId: 'TestLab1',
  submittedAt: '2026-09-24T14:04:00.000Z',
  fileName: FILE_NAME,
  laboratoryDetails: {
    reportingPerson: 'Caroline Ford',
    laboratoryName: 'TestLab1',
    addressLine1: 'Y Buarth',
    addressLine2: null,
    townOrCity: 'Aberystwyth',
    county: null,
    postcode: 'SY23 1ND',
    ukasAccreditationNumber: null
  },
  diagnosticTestsData: [
    {
      pathogen: 'Mycoplasma gallisepticum / M. meleagridis',
      test: 'PCR',
      accreditation: 'Yes'
    }
  ]
}

const workbook = Buffer.from('PK-workbook-bytes')

function buildRequest() {
  return { logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }
}

function uploadOf(type) {
  return azureStorageService.uploadFile.mock.calls.find(
    ([, , metadata]) => metadata.type === type
  )
}

describe('deliverDiagnosticTestsSubmission', () => {
  beforeEach(() => {
    config.set('azure.storage.enabled', true)
    azureStorageService.uploadFile.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    config.set('azure.storage.enabled', false)
  })

  test('Should only log the submission when Azure storage is disabled', async () => {
    config.set('azure.storage.enabled', false)
    const request = buildRequest()
    const { logger } = request

    await deliverDiagnosticTestsSubmission({ request, submission, workbook })

    expect(azureStorageService.uploadFile).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(logger.info).toHaveBeenCalledWith(
      { submission },
      'Diagnostic tests submission received'
    )
    expect(recordPendingSubmission).not.toHaveBeenCalled()
  })

  test('Should keep the delivered record as just submitted for the submission history', async () => {
    const request = buildRequest()

    await deliverDiagnosticTestsSubmission({ request, submission, workbook })

    expect(recordPendingSubmission).toHaveBeenCalledTimes(1)
    expect(recordPendingSubmission).toHaveBeenCalledWith(request, submission)
    expect(recordPendingSubmission.mock.invocationCallOrder[0]).toBeGreaterThan(
      azureStorageService.uploadFile.mock.invocationCallOrder.at(-1)
    )
  })

  test('Should write the workbook under the reference number, named as the record names it', async () => {
    await deliverDiagnosticTestsSubmission({
      submission,
      workbook,
      request: buildRequest()
    })

    const [uploadId, content, metadata] = uploadOf('file')

    expect(uploadId).toBe('REF-1-diagnostic-tests')
    expect(content).toBe(workbook)
    expect(metadata).toEqual({
      blobPrefix: 'REF-1',
      originalName: 'REF-1-diagnostic-tests.xlsx',
      contentType: XLSX_CONTENT_TYPE,
      type: 'file',
      referenceNumber: 'REF-1'
    })
  })

  test('Should write the record as submission.json alongside the workbook', async () => {
    await deliverDiagnosticTestsSubmission({
      submission,
      workbook,
      request: buildRequest()
    })

    const [uploadId, content, metadata] = uploadOf('submission')

    expect(uploadId).toBe('REF-1-submission')
    expect(JSON.parse(content.toString())).toEqual(submission)
    expect(metadata).toEqual({
      blobPrefix: 'REF-1',
      originalName: 'submission.json',
      contentType: 'application/json',
      type: 'submission',
      referenceNumber: 'REF-1'
    })
  })

  test('Should write the workbook before the record, and nothing else', async () => {
    await deliverDiagnosticTestsSubmission({
      submission,
      workbook,
      request: buildRequest()
    })

    expect(
      azureStorageService.uploadFile.mock.calls.map(
        ([, , metadata]) => metadata.type
      )
    ).toEqual(['file', 'submission'])
  })

  test('Should log the submission on receipt and again once delivered', async () => {
    const request = buildRequest()
    const { logger } = request

    await deliverDiagnosticTestsSubmission({ request, submission, workbook })

    expect(logger.info.mock.calls).toEqual([
      [{ submission }, 'Diagnostic tests submission received'],
      [
        { referenceNumber: 'REF-1', fileName: FILE_NAME },
        'Submission delivered to Azure Blob Storage'
      ]
    ])
  })

  test('Should not write the record when the workbook upload fails', async () => {
    azureStorageService.uploadFile.mockRejectedValueOnce(
      new Error('Azure upload failed: container unavailable')
    )
    const request = buildRequest()
    const { logger } = request

    await expect(
      deliverDiagnosticTestsSubmission({ request, submission, workbook })
    ).rejects.toThrow('Azure upload failed: container unavailable')

    expect(azureStorageService.uploadFile).toHaveBeenCalledTimes(1)
    expect(uploadOf('submission')).toBeUndefined()
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(recordPendingSubmission).not.toHaveBeenCalled()
  })

  test('Should surface a failed record upload and not log a delivery', async () => {
    azureStorageService.uploadFile
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(
        new Error('Azure upload failed: container unavailable')
      )
    const request = buildRequest()
    const { logger } = request

    await expect(
      deliverDiagnosticTestsSubmission({ request, submission, workbook })
    ).rejects.toThrow('Azure upload failed: container unavailable')

    expect(azureStorageService.uploadFile).toHaveBeenCalledTimes(2)
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(recordPendingSubmission).not.toHaveBeenCalled()
  })
})
