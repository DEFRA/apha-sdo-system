import { config } from '#/config/config.js'
import { reportTypesByCode } from '#/server/forms/report-types.js'
import {
  findReplacedSubmission,
  findSubmissionByReference,
  isResubmittedBy,
  resubmittedReferencesOf
} from './reported-months.js'
import { SUBMISSION_STATUS, getSubmissionPage } from './submission-history.js'

vi.mock('./submission-history.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSubmissionPage: vi.fn()
}))

const batRabies = reportTypesByCode.get('BR')
const AUGUST_2026 = { month: 8, year: 2026 }

function report(overrides = {}) {
  return {
    referenceNumber: 'REF-1',
    reportType: batRabies,
    reportMonthYear: 'August 2026',
    submittedAt: '2026-09-02T10:00:00.000Z',
    fileName: '2026-08 BR.xlsx',
    status: SUBMISSION_STATUS.ACCEPTED,
    ...overrides
  }
}

/**
 * The history as pages of submissions, newest first
 * @param {object[][]} pages
 */
function historyOf(pages) {
  getSubmissionPage.mockImplementation(async (_request, _types, { page }) => ({
    submissions: pages[page - 1] ?? [],
    page,
    hasNextPage: page < pages.length
  }))
}

function createRequest() {
  return { logger: { warn: vi.fn() } }
}

describe('#reportedMonths', () => {
  afterEach(() => {
    config.reset('submissionHistoryApi.maxScanPages')
  })

  describe('#findReplacedSubmission', () => {
    test('Should find the newest report for the month still being processed or accepted', async () => {
      historyOf([
        [
          report({ referenceNumber: 'OTHER', reportMonthYear: 'July 2026' }),
          report({
            referenceNumber: 'REJECTED',
            status: SUBMISSION_STATUS.REJECTED
          }),
          report({
            referenceNumber: 'PROCESSING',
            reportMonthYear: 'august 2026',
            status: SUBMISSION_STATUS.PROCESSING
          }),
          report({ referenceNumber: 'OLDER' })
        ]
      ])

      const found = await findReplacedSubmission(
        createRequest(),
        batRabies,
        AUGUST_2026
      )

      expect(found.referenceNumber).toBe('PROCESSING')
      expect(getSubmissionPage).toHaveBeenCalledWith(
        expect.anything(),
        [batRabies],
        { page: 1 }
      )
    })

    test('Should read on to later pages until the month is found', async () => {
      historyOf([
        [report({ referenceNumber: 'A', reportMonthYear: 'July 2026' })],
        [report({ referenceNumber: 'B', reportMonthYear: 'June 2026' })],
        [report({ referenceNumber: 'C' })]
      ])

      const found = await findReplacedSubmission(
        createRequest(),
        batRabies,
        AUGUST_2026
      )

      expect(found.referenceNumber).toBe('C')
      expect(getSubmissionPage).toHaveBeenCalledTimes(3)
    })

    test('Should stop after the configured number of pages', async () => {
      config.set('submissionHistoryApi.maxScanPages', 2)
      historyOf([
        [report({ reportMonthYear: 'July 2026' })],
        [report({ reportMonthYear: 'June 2026' })],
        [report()]
      ])

      expect(
        await findReplacedSubmission(createRequest(), batRabies, AUGUST_2026)
      ).toBeNull()
      expect(getSubmissionPage).toHaveBeenCalledTimes(2)
    })

    test('Should find nothing when only a rejected report covers the month', async () => {
      historyOf([[report({ status: SUBMISSION_STATUS.REJECTED })]])

      expect(
        await findReplacedSubmission(createRequest(), batRabies, AUGUST_2026)
      ).toBeNull()
    })

    test('Should not look without a usable month', async () => {
      historyOf([[report()]])

      expect(
        await findReplacedSubmission(createRequest(), batRabies, {})
      ).toBeNull()
      expect(getSubmissionPage).not.toHaveBeenCalled()
    })

    test('Should take a history that cannot be read as nothing to replace', async () => {
      getSubmissionPage.mockRejectedValue(new Error('API down'))
      const request = createRequest()

      expect(
        await findReplacedSubmission(request, batRabies, AUGUST_2026)
      ).toBeNull()
      expect(request.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ reportType: 'BR' }),
        'Reports already submitted for the month could not be read'
      )
    })
  })

  describe('#resubmittedReferencesOf', () => {
    const ahr = reportTypesByCode.get('AHR')
    const diagnosticTests = { code: 'DT' }

    test('Should take a report replaced by a newer one for its month as resubmitted', () => {
      const resubmitted = resubmittedReferencesOf([
        report({
          referenceNumber: 'NEWEST',
          status: SUBMISSION_STATUS.PROCESSING
        }),
        report({ referenceNumber: 'MIDDLE' }),
        report({ referenceNumber: 'OLDEST' }),
        report({ referenceNumber: 'OTHER-MONTH', reportMonthYear: 'July 2026' })
      ])

      expect([...resubmitted]).toEqual(['MIDDLE', 'OLDEST'])
    })

    test('Should not take a report replaced by a rejected one as resubmitted', () => {
      const resubmitted = resubmittedReferencesOf([
        report({ referenceNumber: 'NEW', status: SUBMISSION_STATUS.REJECTED }),
        report({ referenceNumber: 'OLD' })
      ])

      expect(resubmitted.size).toBe(0)
    })

    test('Should take a rejected report replaced by a newer one as resubmitted', () => {
      const resubmitted = resubmittedReferencesOf([
        report({ referenceNumber: 'NEW' }),
        report({ referenceNumber: 'OLD', status: SUBMISSION_STATUS.REJECTED })
      ])

      expect([...resubmitted]).toEqual(['OLD'])
    })

    test('Should not take a report listed twice as replacing itself', () => {
      const resubmitted = resubmittedReferencesOf([
        report({ referenceNumber: 'SAME' }),
        report({
          referenceNumber: 'SAME',
          status: SUBMISSION_STATUS.PROCESSING
        })
      ])

      expect(resubmitted.size).toBe(0)
    })

    test('Should keep report types apart, and leave the diagnostic tests and unknown months alone', () => {
      const resubmitted = resubmittedReferencesOf([
        report({ referenceNumber: 'BR-NEW' }),
        report({ referenceNumber: 'AHR-OLD', reportType: ahr }),
        report({ referenceNumber: 'DT-NEW', reportType: diagnosticTests }),
        report({ referenceNumber: 'DT-OLD', reportType: diagnosticTests }),
        report({ referenceNumber: 'NO-MONTH-NEW', reportMonthYear: null }),
        report({ referenceNumber: 'NO-MONTH-OLD', reportMonthYear: null })
      ])

      expect(resubmitted.size).toBe(0)
    })
  })

  describe('#isResubmittedBy', () => {
    const old = report({
      referenceNumber: 'OLD',
      submittedAt: '2026-09-01T10:00:00.000Z'
    })

    test('Should take a report as resubmitted by a newer one', () => {
      expect(
        isResubmittedBy(
          old,
          report({
            referenceNumber: 'NEW',
            submittedAt: '2026-09-02T10:00:00.000Z'
          })
        )
      ).toBe(true)
    })

    test('Should not take a report as resubmitted by itself, an older one or none', () => {
      expect(isResubmittedBy(old, old)).toBe(false)
      expect(
        isResubmittedBy(
          old,
          report({
            referenceNumber: 'OLDER',
            submittedAt: '2026-08-01T10:00:00.000Z'
          })
        )
      ).toBe(false)
      expect(isResubmittedBy(old, null)).toBe(false)
    })
  })

  describe('#findSubmissionByReference', () => {
    test("Should find a report in the lab's history by its reference", async () => {
      historyOf([
        [report({ referenceNumber: 'A' })],
        [report({ referenceNumber: 'B', status: SUBMISSION_STATUS.REJECTED })]
      ])

      const found = await findSubmissionByReference(
        createRequest(),
        batRabies,
        'B'
      )

      expect(found).toEqual(expect.objectContaining({ referenceNumber: 'B' }))
    })

    test('Should find nothing for a reference the lab has not submitted', async () => {
      historyOf([[report({ referenceNumber: 'A' })]])

      expect(
        await findSubmissionByReference(createRequest(), batRabies, 'NOT-OURS')
      ).toBeNull()
    })

    test('Should throw when the history cannot be read', async () => {
      getSubmissionPage.mockRejectedValue(new Error('API down'))

      await expect(
        findSubmissionByReference(createRequest(), batRabies, 'A')
      ).rejects.toThrow('API down')
    })
  })
})
