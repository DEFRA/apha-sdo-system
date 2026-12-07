import { config } from '#/config/config.js'
import { createServer } from '#/server/server.js'
import { statusCodes } from '#/server/common/constants/status-codes.js'
import { reportTypesByCode } from '#/server/forms/report-types.js'
import { loadPreviousWebFormEntries } from '#/server/forms/services/previous-web-form-entries.js'
import { RESUBMISSION_KEY } from '#/server/forms/services/resubmission-state.js'
import {
  dropWebFormDraft,
  readWebFormDraft,
  saveWebFormDraft
} from '#/test-helpers/web-form-draft.js'
import {
  FIRST_ENTRY_ID,
  buildEntry,
  buildState
} from '#/test-helpers/web-form-model.js'
import {
  SUBMISSION_STATUS,
  getSubmissionPage
} from '../previous-submissions/submission-history.js'
import {
  CANCEL_TEXT,
  CONTINUE_TEXT,
  REPLACE_HEADING_PREFIX,
  REPLACE_WARNING,
  RESUBMIT_HEADING_PREFIX,
  isWebFormSubmission
} from './controller.js'

/**
 * A stand-in cdp-uploader, so the upload page can be opened: the forms
 * engine reads its address from UPLOADER_URL at load time.
 */
const uploader = await vi.hoisted(async () => {
  const { createServer: createHttpServer } = await import('node:http')
  const { randomUUID } = await import('node:crypto')

  const server = createHttpServer((req, res) => {
    res.setHeader('content-type', 'application/json')

    if (req.method === 'POST' && req.url === '/initiate') {
      res.end(
        JSON.stringify({
          uploadId: randomUUID(),
          uploadUrl: 'http://uploader.test/upload-and-scan',
          statusUrl: 'http://uploader.test/status'
        })
      )
      return
    }

    res.end(JSON.stringify({ uploadStatus: 'initiated' }))
  })

  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })

  process.env.UPLOADER_URL = `http://127.0.0.1:${server.address().port}`

  return { close: () => new Promise((resolve) => server.close(resolve)) }
})

// Animal Health Regulations is held back until the lab's diagnostic tests are accepted
vi.mock(
  '#/server/routes/diagnostic-tests/lab-diagnostic-tests.js',
  async (importOriginal) =>
    (
      await import('#/test-helpers/lab-diagnostic-tests.js')
    ).mockLabDiagnosticTestsAccepted(importOriginal)
)
vi.mock(
  '#/server/routes/previous-submissions/submission-history.js',
  async (importOriginal) => ({
    ...(await importOriginal()),
    getSubmissionPage: vi.fn()
  })
)
vi.mock('#/server/forms/services/previous-web-form-entries.js', () => ({
  loadPreviousWebFormEntries: vi.fn()
}))

const batRabies = reportTypesByCode.get('BR')
const ahr = reportTypesByCode.get('AHR')
const WEB_FORM_SLUG = ahr.webFormSlug
const FIRST_ENTRY_PAGE = '/which-pathogen-was-tested'

const user = {
  id: 'user-id',
  name: 'A Person',
  organisationId: 'TestLab1',
  journeys: ['BR', 'AHR']
}

const auth = {
  strategy: 'session',
  credentials: { sessionId: 'test-session', user, claims: {} }
}

function report(reportType, overrides = {}) {
  return {
    referenceNumber: 'REF-OLD',
    reportType,
    reportMonthYear: 'August 2026',
    submittedAt: '2026-09-02T10:00:00.000Z',
    fileName: '2026-08 report.xlsx',
    status: SUBMISSION_STATUS.ACCEPTED,
    ...overrides
  }
}

/**
 * The lab's history, by report type code: a single page each
 */
function historyOf(byCode = {}) {
  getSubmissionPage.mockImplementation(async (_request, reportTypes) => ({
    submissions: reportTypes.flatMap(({ code }) => byCode[code] ?? []),
    page: 1,
    hasNextPage: false
  }))
}

describe('replace report routes', () => {
  let server

  // Session state and CSRF protection both live in cookies, so carry them
  // across requests like a browser would
  const jar = new Map()

  function rememberCookies(res) {
    for (const header of [res.headers['set-cookie']].flat()) {
      if (!header) {
        continue
      }
      const [name, ...rest] = header.split(';')[0].split('=')
      jar.set(name, rest.join('='))
    }
  }

  function withCookies(options) {
    const cookie = [...jar.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ')

    return { ...options, auth, headers: { ...options.headers, cookie } }
  }

  async function get(url) {
    const res = await server.inject(withCookies({ method: 'GET', url }))
    rememberCookies(res)
    return res
  }

  async function post(url, payload = {}) {
    if (!jar.has('crumb')) {
      await get('/submission-welcome')
    }

    const res = await server.inject(
      withCookies({
        method: 'POST',
        url,
        payload: { ...payload, crumb: jar.get('crumb') }
      })
    )
    rememberCookies(res)
    return res
  }

  beforeAll(async () => {
    config.set('azure.storage.enabled', false)
    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
    await uploader.close()
  })

  beforeEach(async () => {
    jar.clear()
    historyOf()
    await dropWebFormDraft(server, user)
  })

  test('Should tell a web form report from an uploaded one by its file name', () => {
    expect(
      isWebFormSubmission(
        ahr,
        report(ahr, {
          fileName: 'REF-OLD-2026-08-animal-health-regulations.xlsx'
        })
      )
    ).toBe(true)
    expect(isWebFormSubmission(ahr, report(ahr))).toBe(false)
    expect(
      isWebFormSubmission(
        batRabies,
        report(batRabies, {
          fileName: 'REF-OLD-2026-08-animal-health-regulations.xlsx'
        })
      )
    ).toBe(false)
  })

  describe('a month already reported, entered on the report date page', () => {
    async function enterAugust2026(slug = 'bat-rabies', path = '/report-date') {
      await get(`/${slug}${path}`)

      return post(`/${slug}${path}`, {
        reportDate__month: '8',
        reportDate__year: '2026'
      })
    }

    test('Should go straight on when the month has no report', async () => {
      historyOf({ BR: [report(batRabies, { reportMonthYear: 'July 2026' })] })

      const res = await enterAugust2026()

      expect(res.headers.location).toBe('/bat-rabies/files-upload')
    })

    test('Should go straight on when the month only has a rejected report', async () => {
      historyOf({
        BR: [report(batRabies, { status: SUBMISSION_STATUS.REJECTED })]
      })

      const res = await enterAugust2026()

      expect(res.headers.location).toBe('/bat-rabies/files-upload')
    })

    test('Should ask the user to confirm replacing the report, then go on to the upload', async () => {
      historyOf({ BR: [report(batRabies)] })

      const entered = await enterAugust2026()

      expect(entered.statusCode).toBe(statusCodes.seeOther)
      expect(entered.headers.location).toBe('/bat-rabies/replace-report')

      const confirmation = await get('/bat-rabies/replace-report')

      expect(confirmation.statusCode).toBe(statusCodes.ok)
      expect(confirmation.result).toContain(
        `${REPLACE_HEADING_PREFIX} August 2026`
      )
      expect(confirmation.result).toContain('Bat rabies report')
      expect(confirmation.result).toContain('REF-OLD')
      expect(confirmation.result).toContain('2 September 2026')
      expect(confirmation.result).toContain(REPLACE_WARNING)
      expect(confirmation.result).toContain(CONTINUE_TEXT)
      expect(confirmation.result).toContain(CANCEL_TEXT)
      expect(confirmation.result).toContain('govuk-button--warning')
      expect(confirmation.result).toContain(
        'href="/bat-rabies" class="govuk-back-link"'
      )

      const confirmed = await post('/bat-rabies/replace-report', {
        confirm: 'true'
      })

      expect(confirmed.headers.location).toBe('/bat-rabies/files-upload')

      // The upload page is the resubmission for the month
      const uploadPage = await get('/bat-rabies/files-upload')
      expect(uploadPage.statusCode).toBe(statusCodes.ok)
      expect(uploadPage.result).toContain(
        'Resubmit your report for August 2026'
      )
      expect(uploadPage.result).toContain(
        'This is a resubmission for August 2026. The data in the file you upload will replace all the data in report REF-OLD.'
      )

      // Confirmed for the month: not asked again
      const again = await enterAugust2026()
      expect(again.headers.location).toBe('/bat-rabies/files-upload')
    })

    test('Should make the upload an ordinary one again once the month is changed', async () => {
      historyOf({ BR: [report(batRabies)] })

      await enterAugust2026()
      await post('/bat-rabies/replace-report', { confirm: 'true' })

      const changed = await post('/bat-rabies/report-date', {
        reportDate__month: '7',
        reportDate__year: '2026'
      })
      expect(changed.headers.location).toBe('/bat-rabies/files-upload')

      const uploadPage = await get('/bat-rabies/files-upload')
      expect(uploadPage.result).toContain('Upload your report')
      expect(uploadPage.result).not.toContain('Resubmit your report')
      expect(uploadPage.result).not.toContain('govuk-inset-text')
    })

    test('Should drop the month on Cancel and leave for Submission Welcome', async () => {
      historyOf({ BR: [report(batRabies)] })

      await enterAugust2026()
      const cancelled = await post('/bat-rabies/replace-report', {
        confirm: 'false'
      })

      expect(cancelled.headers.location).toBe('/submission-welcome')

      // With no month, there is nothing to confirm: back to the journey
      const confirmation = await get('/bat-rabies/replace-report')
      expect(confirmation.headers.location).toBe('/bat-rabies')
    })

    test('Should go on without asking when there is nothing to replace', async () => {
      await enterAugust2026()

      const confirmation = await get('/bat-rabies/replace-report')
      const posted = await post('/bat-rabies/replace-report', {
        confirm: 'true'
      })

      expect(confirmation.headers.location).toBe('/bat-rabies/files-upload')
      expect(posted.headers.location).toBe('/bat-rabies/files-upload')
    })

    test('Should go on without asking again once confirmed', async () => {
      historyOf({ BR: [report(batRabies)] })

      await enterAugust2026()
      await post('/bat-rabies/replace-report', { confirm: 'true' })

      const confirmation = await get('/bat-rabies/replace-report')

      expect(confirmation.headers.location).toBe('/bat-rabies/files-upload')
    })

    test('Should keep a change link on the confirmation form', async () => {
      historyOf({ AHR: [report(ahr)] })
      await saveWebFormDraft(server, user, buildState([buildEntry()]))

      const returnUrl = encodeURIComponent(`/${WEB_FORM_SLUG}/summary`)
      const confirmation = await get(
        `/${WEB_FORM_SLUG}/replace-report?returnUrl=${returnUrl}`
      )

      expect(confirmation.result).toContain(
        `action="/${WEB_FORM_SLUG}/replace-report?returnUrl=${returnUrl}"`
      )
    })

    test('Should go on with the web form where the report picks up', async () => {
      historyOf({ AHR: [report(ahr)] })

      const entered = await enterAugust2026(
        WEB_FORM_SLUG,
        '/what-month-does-your-report-cover'
      )

      expect(entered.headers.location).toBe(`/${WEB_FORM_SLUG}/replace-report`)

      const confirmed = await post(`/${WEB_FORM_SLUG}/replace-report`, {
        confirm: 'true'
      })

      expect(confirmed.headers.location).toBe(
        `/${WEB_FORM_SLUG}${FIRST_ENTRY_PAGE}`
      )
      expect((await readWebFormDraft(server, user))[RESUBMISSION_KEY]).toEqual({
        reportMonth: '2026-08',
        replaces: 'REF-OLD'
      })
    })

    test('Should return to where a change came from once confirmed', async () => {
      historyOf({ AHR: [report(ahr)] })
      await saveWebFormDraft(server, user, buildState([buildEntry()]))

      const returnUrl = encodeURIComponent(`/${WEB_FORM_SLUG}/summary`)
      const confirmed = await post(
        `/${WEB_FORM_SLUG}/replace-report?returnUrl=${returnUrl}`,
        { confirm: 'true' }
      )

      expect(confirmed.headers.location).toBe(`/${WEB_FORM_SLUG}/summary`)
    })

    test('Should keep the entries of a web form report on Cancel, but not the month', async () => {
      historyOf({ AHR: [report(ahr)] })
      await saveWebFormDraft(server, user, buildState([buildEntry()]))

      await post(`/${WEB_FORM_SLUG}/replace-report`, { confirm: 'false' })

      const draft = await readWebFormDraft(server, user)
      expect(draft.entries).toHaveLength(1)
      expect(draft).not.toHaveProperty('reportDate__month')
    })

    test('Should not serve a journey that does not exist', async () => {
      const res = await get('/not-a-journey/replace-report')

      expect(res.statusCode).toBe(statusCodes.notFound)
    })
  })

  describe('Resubmit on the previous submissions page', () => {
    test('Should confirm submitting an uploaded report again, then open the upload page for its month', async () => {
      historyOf({ BR: [report(batRabies)] })

      const confirmation = await get('/bat-rabies/resubmit/REF-OLD')

      expect(confirmation.statusCode).toBe(statusCodes.ok)
      expect(confirmation.result).toContain(
        `${REPLACE_HEADING_PREFIX} August 2026`
      )
      expect(confirmation.result).toContain(REPLACE_WARNING)
      expect(confirmation.result).toContain(
        'href="/previous-submissions" class="govuk-back-link"'
      )
      expect(confirmation.result).toContain(
        'action="/bat-rabies/resubmit/REF-OLD"'
      )

      const confirmed = await post('/bat-rabies/resubmit/REF-OLD', {
        confirm: 'true'
      })

      expect(confirmed.headers.location).toBe('/bat-rabies/files-upload')

      const uploadPage = await get('/bat-rabies/files-upload')

      expect(uploadPage.headers.location).toBeUndefined()
      expect(uploadPage.statusCode).toBe(statusCodes.ok)
      expect(uploadPage.result).toContain(
        'Resubmit your report for August 2026'
      )
      expect(uploadPage.result).toContain(
        'This is a resubmission for August 2026. The data in the file you upload will replace all the data in report REF-OLD.'
      )
      expect(uploadPage.result).toContain('Report-2026-08.xlsx')
    })

    test('Should offer to submit a rejected report again without a replacement warning', async () => {
      historyOf({
        BR: [report(batRabies, { status: SUBMISSION_STATUS.REJECTED })]
      })

      const confirmation = await get('/bat-rabies/resubmit/REF-OLD')

      expect(confirmation.result).toContain(
        `${RESUBMIT_HEADING_PREFIX} August 2026`
      )
      expect(confirmation.result).toContain('was not accepted')
      expect(confirmation.result).not.toContain(REPLACE_WARNING)
      expect(confirmation.result).not.toContain('govuk-button--warning')
    })

    test('Should leave for Submission Welcome on Cancel', async () => {
      historyOf({ BR: [report(batRabies)] })

      const cancelled = await post('/bat-rabies/resubmit/REF-OLD', {
        confirm: 'false'
      })

      expect(cancelled.headers.location).toBe('/submission-welcome')
    })

    test('Should go through the entries of a web form report, filled in, the month answered', async () => {
      const webFormReport = report(ahr, {
        fileName: 'REF-OLD-2026-08-animal-health-regulations.xlsx'
      })
      historyOf({ AHR: [webFormReport] })
      loadPreviousWebFormEntries.mockResolvedValue([
        buildEntry({ added: true })
      ])
      await saveWebFormDraft(
        server,
        user,
        buildState([buildEntry()], { reportDate__month: 3 })
      )

      const confirmation = await get(
        '/animal-health-regulations/resubmit/REF-OLD'
      )
      expect(confirmation.result).toContain(
        'You also have a saved web form report that has not been submitted.'
      )

      const confirmed = await post(
        '/animal-health-regulations/resubmit/REF-OLD',
        { confirm: 'true' }
      )

      expect(loadPreviousWebFormEntries).toHaveBeenCalledWith(
        expect.anything(),
        ahr,
        'REF-OLD'
      )
      expect(confirmed.headers.location).toBe(
        `/${WEB_FORM_SLUG}${FIRST_ENTRY_PAGE}/${FIRST_ENTRY_ID}`
      )

      const entryPage = await get(confirmed.headers.location)
      expect(entryPage.statusCode).toBe(statusCodes.ok)
      expect(entryPage.result).toContain('Edit entry 1')
      expect(entryPage.result).toContain(
        'href="/previous-submissions" class="govuk-back-link"'
      )

      const draft = await readWebFormDraft(server, user)
      expect(draft).toEqual(
        expect.objectContaining({
          reportDate__month: 8,
          reportDate__year: 2026,
          entries: [buildEntry({ added: true })],
          [RESUBMISSION_KEY]: {
            reportMonth: '2026-08',
            replaces: 'REF-OLD',
            walkthrough: true
          }
        })
      )
    })

    test('Should start the web form afresh, the month answered, when the entries cannot be read', async () => {
      historyOf({
        AHR: [
          report(ahr, {
            fileName: 'REF-OLD-2026-08-animal-health-regulations.xlsx'
          })
        ]
      })
      loadPreviousWebFormEntries.mockResolvedValue(null)

      const confirmed = await post(
        '/animal-health-regulations/resubmit/REF-OLD',
        { confirm: 'true' }
      )

      expect(confirmed.headers.location).toBe(
        `/${WEB_FORM_SLUG}${FIRST_ENTRY_PAGE}`
      )

      const draft = await readWebFormDraft(server, user)
      expect(draft.entries).toEqual([])
      expect(draft[RESUBMISSION_KEY].entriesUnavailable).toBe(true)
    })

    test('Should send an uploaded Animal Health Regulations report to the upload page', async () => {
      historyOf({ AHR: [report(ahr)] })

      const confirmed = await post(
        '/animal-health-regulations/resubmit/REF-OLD',
        { confirm: 'true' }
      )

      expect(confirmed.headers.location).toBe(
        '/animal-health-regulations/files-upload'
      )
      expect(loadPreviousWebFormEntries).not.toHaveBeenCalled()
    })

    test("Should not find a report that is not the lab's", async () => {
      historyOf({ BR: [report(batRabies)] })

      const res = await get('/bat-rabies/resubmit/NOT-OURS')

      expect(res.statusCode).toBe(statusCodes.notFound)
    })

    test('Should not submit again a report a newer one has replaced', async () => {
      historyOf({
        BR: [
          report(batRabies, {
            referenceNumber: 'REF-NEW',
            submittedAt: '2026-12-07T10:00:00.000Z',
            status: SUBMISSION_STATUS.PROCESSING
          }),
          report(batRabies)
        ]
      })

      const res = await get('/bat-rabies/resubmit/REF-OLD')

      expect(res.statusCode).toBe(statusCodes.notFound)
    })

    test('Should not offer to submit again a report still being processed', async () => {
      historyOf({
        BR: [report(batRabies, { status: SUBMISSION_STATUS.PROCESSING })]
      })

      const res = await get('/bat-rabies/resubmit/REF-OLD')

      expect(res.statusCode).toBe(statusCodes.notFound)
    })

    test('Should not serve the diagnostic tests, or the web form slug', async () => {
      for (const url of [
        '/diagnostic-tests/resubmit/REF-OLD',
        `/${WEB_FORM_SLUG}/resubmit/REF-OLD`
      ]) {
        const res = await get(url)

        expect(res.statusCode).toBe(statusCodes.notFound)
      }
    })

    test('Should say so when the history cannot be read', async () => {
      getSubmissionPage.mockRejectedValue(new Error('API down'))

      const res = await get('/bat-rabies/resubmit/REF-OLD')

      expect(res.statusCode).toBe(503)
    })

    test('Should start the report from the beginning when its month is not known', async () => {
      historyOf({
        BR: [report(batRabies, { reportMonthYear: null })],
        AHR: [report(ahr, { reportMonthYear: null })]
      })

      const batRabiesRes = await get('/bat-rabies/resubmit/REF-OLD')
      const ahrRes = await post('/animal-health-regulations/resubmit/REF-OLD', {
        confirm: 'true'
      })

      expect(batRabiesRes.headers.location).toBe('/bat-rabies')
      expect(ahrRes.headers.location).toBe(
        '/animal-health-regulations/how-to-report'
      )
    })

    test('Should submit a rejected report again with nothing to replace', async () => {
      historyOf({
        BR: [report(batRabies, { status: SUBMISSION_STATUS.REJECTED })]
      })

      await post('/bat-rabies/resubmit/REF-OLD', { confirm: 'true' })
      const uploadPage = await get('/bat-rabies/files-upload')

      expect(uploadPage.result).toContain(
        'This is a resubmission for August 2026.'
      )
      expect(uploadPage.result).not.toContain('will replace all the data')
    })

    test('Should turn away a user whose roles do not grant the report type', async () => {
      historyOf({ BR: [report(batRabies)] })

      const res = await server.inject({
        method: 'GET',
        url: '/bat-rabies/resubmit/REF-OLD',
        auth: {
          ...auth,
          credentials: {
            ...auth.credentials,
            user: { ...user, journeys: ['AHR'] }
          }
        }
      })

      expect(res.statusCode).toBe(statusCodes.redirect)
      expect(res.headers.location).toBe('/no-access')
    })
  })
})
