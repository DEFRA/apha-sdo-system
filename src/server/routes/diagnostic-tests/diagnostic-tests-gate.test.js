import { config } from '#/config/config.js'
import { createServer } from '#/server/server.js'
import { AUTH_PATHS } from '#/server/auth/auth-constants.js'
import { statusCodes } from '#/server/common/constants/status-codes.js'
import {
  diagnosticTestsSubmissionType,
  howToReportPath,
  reportTypesBySlug
} from '#/server/forms/report-types.js'
import {
  SUBMISSION_STATUS,
  getSubmissionPage
} from '../previous-submissions/submission-history.js'
import { REPORT_METHOD } from '../report-method/controller.js'
import { DIAGNOSTIC_TESTS_PATH, accreditationFieldId } from './controller.js'
import {
  DIAGNOSTIC_TESTS_STATUS,
  carriesDiagnosticTests,
  diagnosticTestsStatusOf,
  isHeldBackForDiagnosticTests,
  requireDiagnosticTestsFirst
} from './diagnostic-tests-gate.js'
import { LABORATORY_DETAILS_PATH } from './laboratory-details.js'
import { testsByKey } from './qualifying-tests.js'

vi.mock(
  '#/server/routes/previous-submissions/submission-history.js',
  async (importOriginal) => ({
    ...(await importOriginal()),
    getSubmissionPage: vi.fn()
  })
)

const ahr = reportTypesBySlug.get('animal-health-regulations')
const batRabies = reportTypesBySlug.get('bat-rabies')
const HOW_TO_REPORT = howToReportPath(ahr)

// TestLab1's latest diagnostic tests submission as the store keeps it
const KEPT = {
  referenceNumber: 'DT2-NEW-222',
  submittedAt: '2026-11-30T10:00:00.000Z',
  accepted: false,
  tests: { 'bhv-fat': 'Yes' }
}

/**
 * A row of the lab's diagnostic tests as the submission history reads it
 */
function row(referenceNumber, status, submittedAt = KEPT.submittedAt) {
  return {
    referenceNumber,
    reportType: diagnosticTestsSubmissionType,
    reportMonthYear: 'November 2026',
    submittedAt,
    fileName: `${referenceNumber}-diagnostic-tests.xlsx`,
    status
  }
}

function historyWith(submissions) {
  getSubmissionPage.mockResolvedValue({
    submissions,
    page: 1,
    hasNextPage: false
  })
}

/**
 * A cache policy that keeps what it is given, as catbox does
 */
function createCache(kept) {
  const values = new Map(kept ? [['Test Lab 1', kept]] : [])

  return {
    values,
    get: vi.fn(async (key) => values.get(key) ?? null),
    set: vi.fn(async (key, value) => {
      values.set(key, structuredClone(value))
    })
  }
}

/**
 * A request from a user of TestLab1 ("Test Lab 1"), whose lab has the given
 * diagnostic tests submission kept for it
 */
function createRequest({
  slug,
  path = slug === undefined ? '/' : `/${slug}`,
  journeys = ['BR', 'AHR'],
  isAuthenticated = true,
  kept = null,
  cache = createCache(kept)
} = {}) {
  return {
    params: slug === undefined ? {} : { slug },
    path,
    auth: {
      isAuthenticated,
      credentials: isAuthenticated
        ? { user: { id: 'user-id', organisationId: 'TestLab1', journeys } }
        : undefined
    },
    server: { app: { labDiagnosticTests: cache } },
    app: {},
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  }
}

function createToolkit() {
  const response = { takeover: vi.fn() }
  response.takeover.mockReturnValue(response)

  return {
    continue: Symbol('continue'),
    redirect: vi.fn().mockReturnValue(response),
    response
  }
}

const apiEnabled = config.get('submissionHistoryApi.enabled')

afterEach(() => {
  config.set('submissionHistoryApi.enabled', apiEnabled)
})

describe('diagnosticTestsStatusOf', () => {
  describe('with the API turned off, as locally', () => {
    beforeEach(() => {
      config.set('submissionHistoryApi.enabled', false)
    })

    test('takes a submission kept for the lab as accepted', async () => {
      expect(await diagnosticTestsStatusOf(createRequest({ kept: KEPT }))).toBe(
        DIAGNOSTIC_TESTS_STATUS.ACCEPTED
      )
      expect(getSubmissionPage).not.toHaveBeenCalled()
    })

    test('reads a lab with nothing kept as not set up', async () => {
      expect(await diagnosticTestsStatusOf(createRequest())).toBe(
        DIAGNOSTIC_TESTS_STATUS.NOT_SET_UP
      )
    })
  })

  describe('with the API turned on', () => {
    beforeEach(() => {
      config.set('submissionHistoryApi.enabled', true)
      historyWith([])
    })

    test('does not ask the API once the kept submission is accepted', async () => {
      expect(
        await diagnosticTestsStatusOf(
          createRequest({ kept: { ...KEPT, accepted: true } })
        )
      ).toBe(DIAGNOSTIC_TESTS_STATUS.ACCEPTED)
      expect(getSubmissionPage).not.toHaveBeenCalled()
    })

    test("asks for the lab's diagnostic tests, and reads none as not set up", async () => {
      const request = createRequest()

      expect(await diagnosticTestsStatusOf(request)).toBe(
        DIAGNOSTIC_TESTS_STATUS.NOT_SET_UP
      )
      expect(getSubmissionPage).toHaveBeenCalledWith(request, [
        diagnosticTestsSubmissionType
      ])
    })

    test('reads the kept submission as processing until the API returns it, even after an earlier one was accepted', async () => {
      historyWith([row('DT1-OLD-111', SUBMISSION_STATUS.ACCEPTED)])

      expect(await diagnosticTestsStatusOf(createRequest({ kept: KEPT }))).toBe(
        DIAGNOSTIC_TESTS_STATUS.PROCESSING
      )
    })

    test.each([
      [SUBMISSION_STATUS.PROCESSING, DIAGNOSTIC_TESTS_STATUS.PROCESSING],
      [SUBMISSION_STATUS.REJECTED, DIAGNOSTIC_TESTS_STATUS.REJECTED]
    ])(
      'reads the kept submission %s by the API as %s',
      async (status, expected) => {
        const cache = createCache(KEPT)

        historyWith([
          row(KEPT.referenceNumber, status),
          row('DT1-OLD-111', SUBMISSION_STATUS.ACCEPTED)
        ])

        expect(await diagnosticTestsStatusOf(createRequest({ cache }))).toBe(
          expected
        )
        expect(cache.set).not.toHaveBeenCalled()
      }
    )

    test('marks the kept submission accepted once any of its rows is, so the API is not asked again', async () => {
      const cache = createCache(KEPT)

      historyWith([
        row(KEPT.referenceNumber, SUBMISSION_STATUS.PROCESSING),
        row(KEPT.referenceNumber, SUBMISSION_STATUS.ACCEPTED)
      ])

      expect(await diagnosticTestsStatusOf(createRequest({ cache }))).toBe(
        DIAGNOSTIC_TESTS_STATUS.ACCEPTED
      )
      expect(cache.values.get('Test Lab 1')).toEqual({
        ...KEPT,
        accepted: true
      })

      getSubmissionPage.mockClear()

      expect(await diagnosticTestsStatusOf(createRequest({ cache }))).toBe(
        DIAGNOSTIC_TESTS_STATUS.ACCEPTED
      )
      expect(getSubmissionPage).not.toHaveBeenCalled()
    })

    test('goes by the newest submission the API returns when none is kept, keeping it once accepted', async () => {
      const cache = createCache()

      historyWith([
        row('DT3-API-333', SUBMISSION_STATUS.ACCEPTED, '2026-11-29T09:00:00Z'),
        row('DT1-OLD-111', SUBMISSION_STATUS.REJECTED)
      ])

      expect(await diagnosticTestsStatusOf(createRequest({ cache }))).toBe(
        DIAGNOSTIC_TESTS_STATUS.ACCEPTED
      )
      expect(cache.values.get('Test Lab 1')).toEqual({
        referenceNumber: 'DT3-API-333',
        submittedAt: '2026-11-29T09:00:00Z',
        accepted: true
      })
    })

    test('holds back a lab whose newest submission was rejected, whatever came before', async () => {
      historyWith([
        row('DT3-API-333', SUBMISSION_STATUS.REJECTED),
        row('DT1-OLD-111', SUBMISSION_STATUS.ACCEPTED)
      ])

      expect(await diagnosticTestsStatusOf(createRequest())).toBe(
        DIAGNOSTIC_TESTS_STATUS.REJECTED
      )
    })

    test('reads an API it cannot read as unavailable', async () => {
      getSubmissionPage.mockRejectedValue(
        new Error('Submission history API responded 500')
      )

      expect(await diagnosticTestsStatusOf(createRequest({ kept: KEPT }))).toBe(
        DIAGNOSTIC_TESTS_STATUS.UNAVAILABLE
      )
    })

    test('works it out once per request', async () => {
      const request = createRequest()

      await diagnosticTestsStatusOf(request)
      await diagnosticTestsStatusOf(request)

      expect(getSubmissionPage).toHaveBeenCalledTimes(1)
    })
  })
})

describe('carriesDiagnosticTests', () => {
  test('is true only for Animal Health Regulations', () => {
    expect(carriesDiagnosticTests(ahr)).toBe(true)
    expect(carriesDiagnosticTests(batRabies)).toBe(false)
    expect(carriesDiagnosticTests(undefined)).toBe(false)
  })
})

describe('isHeldBackForDiagnosticTests', () => {
  beforeEach(() => {
    config.set('submissionHistoryApi.enabled', true)
  })

  test("holds back Animal Health Regulations until the lab's latest diagnostic tests are accepted", async () => {
    historyWith([row(KEPT.referenceNumber, SUBMISSION_STATUS.PROCESSING)])
    expect(
      await isHeldBackForDiagnosticTests(createRequest({ kept: KEPT }), ahr)
    ).toBe(true)

    historyWith([row(KEPT.referenceNumber, SUBMISSION_STATUS.ACCEPTED)])
    expect(
      await isHeldBackForDiagnosticTests(createRequest({ kept: KEPT }), ahr)
    ).toBe(false)
  })

  test('never holds back another report type, or a user who cannot update the tests', async () => {
    expect(await isHeldBackForDiagnosticTests(createRequest(), batRabies)).toBe(
      false
    )
    expect(await isHeldBackForDiagnosticTests(createRequest(), undefined)).toBe(
      false
    )
    expect(
      await isHeldBackForDiagnosticTests(
        createRequest({ journeys: ['BR'] }),
        ahr
      )
    ).toBe(false)
    expect(
      await isHeldBackForDiagnosticTests(
        createRequest({ isAuthenticated: false }),
        ahr
      )
    ).toBe(false)
    expect(getSubmissionPage).not.toHaveBeenCalled()
  })
})

describe('requireDiagnosticTestsFirst', () => {
  beforeEach(() => {
    config.set('submissionHistoryApi.enabled', false)
  })

  test.each([
    [ahr.slug, `/${ahr.slug}`],
    [ahr.webFormSlug, `/${ahr.webFormSlug}`],
    [ahr.slug, `${HOW_TO_REPORT}/start-new`]
  ])(
    'sends a user to how to report from %s (%s) until their diagnostic tests are accepted',
    async (slug, path) => {
      const request = createRequest({ slug, path })
      const h = createToolkit()

      expect(await requireDiagnosticTestsFirst(request, h)).toBe(h.response)
      expect(h.redirect).toHaveBeenCalledWith(HOW_TO_REPORT)
      expect(h.response.takeover).toHaveBeenCalled()
      expect(request.logger.info).toHaveBeenCalledWith(
        { userId: 'user-id', reportType: 'AHR' },
        expect.any(String)
      )
    }
  )

  test('lets how to report through, where updating the tests is offered', async () => {
    const h = createToolkit()

    expect(
      await requireDiagnosticTestsFirst(
        createRequest({ slug: ahr.slug, path: HOW_TO_REPORT }),
        h
      )
    ).toBe(h.continue)
    expect(h.redirect).not.toHaveBeenCalled()
  })

  test('lets a user in once their diagnostic tests are accepted', async () => {
    const h = createToolkit()

    expect(
      await requireDiagnosticTestsFirst(
        createRequest({ slug: ahr.slug, kept: KEPT }),
        h
      )
    ).toBe(h.continue)
    expect(h.redirect).not.toHaveBeenCalled()
  })

  test('ignores other report types and routes that are not report journeys', async () => {
    const h = createToolkit()

    expect(
      await requireDiagnosticTestsFirst(
        createRequest({ slug: batRabies.slug }),
        h
      )
    ).toBe(h.continue)
    expect(await requireDiagnosticTestsFirst(createRequest(), h)).toBe(
      h.continue
    )
    expect(
      await requireDiagnosticTestsFirst(createRequest({ slug: 'help' }), h)
    ).toBe(h.continue)
    expect(h.redirect).not.toHaveBeenCalled()
  })

  test('leaves unauthenticated requests to the cookie strategy', async () => {
    const h = createToolkit()

    expect(
      await requireDiagnosticTestsFirst(
        createRequest({ slug: ahr.slug, isAuthenticated: false }),
        h
      )
    ).toBe(h.continue)
  })
})

describe('diagnostic tests first (end to end)', () => {
  let server

  const AHR_URLS = [
    `/${ahr.slug}/report-date`,
    `/${ahr.webFormSlug}/what-month-does-your-report-cover`
  ]

  function authFor({ journeys = ['BR', 'AHR'], lab = 'TestLab1' } = {}) {
    return {
      strategy: 'session',
      credentials: {
        sessionId: 'test-session',
        user: {
          id: 'user-id',
          name: 'A Person',
          organisationId: lab,
          journeys
        },
        claims: {}
      }
    }
  }

  function cookiesOf(response) {
    return new Map(
      [response.headers['set-cookie']]
        .flat()
        .filter(Boolean)
        .map((header) => header.split(';')[0].split(/=(.*)/s).slice(0, 2))
    )
  }

  /**
   * Submits TestLab1's tests through the laboratory details and diagnostic
   * tests pages, as a user would, and returns the reference they were
   * submitted under
   */
  async function submitDiagnosticTests() {
    const auth = authFor()
    const page = await server.inject({
      method: 'GET',
      url: LABORATORY_DETAILS_PATH,
      auth
    })
    const crumb = cookiesOf(page).get('crumb')
    const details = await server.inject({
      method: 'POST',
      url: LABORATORY_DETAILS_PATH,
      auth,
      headers: { cookie: `crumb=${crumb}` },
      payload: {
        crumb,
        addressLine1: 'Y Buarth',
        townOrCity: 'Aberystwyth',
        postcode: 'SY23 1ND'
      }
    })

    expect(details.statusCode).toBe(statusCodes.seeOther)

    // The crumb, and the session holding the laboratory details
    const cookie = [...new Map([...cookiesOf(page), ...cookiesOf(details)])]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ')
    const submitted = await server.inject({
      method: 'POST',
      url: DIAGNOSTIC_TESTS_PATH,
      auth,
      headers: { cookie },
      payload: {
        crumb,
        tests: 'bhv-fat',
        [accreditationFieldId(testsByKey.get('bhv-fat'))]: 'Yes'
      }
    })

    expect(submitted.statusCode).toBe(statusCodes.seeOther)

    return (await server.app.labDiagnosticTests.get('Test Lab 1'))
      .referenceNumber
  }

  function open(url, auth = authFor()) {
    return server.inject({ method: 'GET', url, auth })
  }

  const azureStorageEnabled = config.get('azure.storage.enabled')

  beforeAll(async () => {
    // Defining the tests delivers them; a developer's .env may point at Azure
    config.set('azure.storage.enabled', false)
    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    config.set('azure.storage.enabled', azureStorageEnabled)
    await server.stop({ timeout: 0 })
  })

  beforeEach(async () => {
    config.set('submissionHistoryApi.enabled', false)
    await server.app.labDiagnosticTests.drop('Test Lab 1')
    await server.app.labDiagnosticTests.drop('Test Lab 2')
  })

  test.each([...AHR_URLS, `${HOW_TO_REPORT}/start-new`])(
    'Should send the user from %s to how to report until the lab has submitted its tests',
    async (url) => {
      const { statusCode, headers } = await open(url)

      expect(statusCode).toBe(statusCodes.redirect)
      expect(headers.location).toBe(HOW_TO_REPORT)
    }
  )

  test.each(AHR_URLS)(
    'Should open %s once the lab has submitted its tests, with the API turned off',
    async (url) => {
      await submitDiagnosticTests()

      const { statusCode } = await open(url)

      expect(statusCode).toBe(statusCodes.ok)
    }
  )

  test('Should hold reporting back until the pipeline accepts the tests, then stop asking', async () => {
    const referenceNumber = await submitDiagnosticTests()

    config.set('submissionHistoryApi.enabled', true)

    historyWith([row(referenceNumber, SUBMISSION_STATUS.PROCESSING)])
    const processing = await open(AHR_URLS[0])

    expect(processing.statusCode).toBe(statusCodes.redirect)
    expect(processing.headers.location).toBe(HOW_TO_REPORT)

    historyWith([row(referenceNumber, SUBMISSION_STATUS.ACCEPTED)])
    const accepted = await open(AHR_URLS[0])

    expect(accepted.statusCode).toBe(statusCodes.ok)

    getSubmissionPage.mockClear()
    await open(AHR_URLS[1])

    expect(getSubmissionPage).not.toHaveBeenCalled()
  })

  test('Should hold reporting back again when the lab updates its accepted tests', async () => {
    const first = await submitDiagnosticTests()

    config.set('submissionHistoryApi.enabled', true)
    historyWith([row(first, SUBMISSION_STATUS.ACCEPTED)])

    expect((await open(AHR_URLS[0])).statusCode).toBe(statusCodes.ok)

    await submitDiagnosticTests()
    const { statusCode, headers } = await open(AHR_URLS[0])

    expect(statusCode).toBe(statusCodes.redirect)
    expect(headers.location).toBe(HOW_TO_REPORT)
  })

  test('Should offer Animal Health Regulations on Submission Welcome before the lab has submitted its tests', async () => {
    const { result } = await open('/submission-welcome')

    expect(result).toEqual(expect.stringContaining(`value="${ahr.slug}"`))
  })

  test('Should offer reporting on how to report once the tests are accepted', async () => {
    const before = await open(HOW_TO_REPORT)

    await submitDiagnosticTests()

    const after = await open(HOW_TO_REPORT)

    expect(before.statusCode).toBe(statusCodes.ok)
    expect(before.result).not.toEqual(
      expect.stringContaining(`value="${REPORT_METHOD.FILE_UPLOAD}"`)
    )
    expect(before.result).toEqual(
      expect.stringContaining(
        `value="${REPORT_METHOD.UPDATE_DIAGNOSTIC_TESTS}"`
      )
    )
    expect(after.result).toEqual(
      expect.stringContaining(`value="${REPORT_METHOD.FILE_UPLOAD}"`)
    )
    expect(after.result).toEqual(
      expect.stringContaining(`value="${REPORT_METHOD.WEB_FORM}"`)
    )
    expect(after.result).toEqual(
      expect.stringContaining(
        `value="${REPORT_METHOD.UPDATE_DIAGNOSTIC_TESTS}"`
      )
    )
  })

  test("Should still hold back another lab's user", async () => {
    await submitDiagnosticTests()

    const { statusCode, headers } = await open(
      AHR_URLS[0],
      authFor({ lab: 'TestLab2' })
    )

    expect(statusCode).toBe(statusCodes.redirect)
    expect(headers.location).toBe(HOW_TO_REPORT)
  })

  test('Should never hold back Bat rabies', async () => {
    const { statusCode } = await open(`/${batRabies.slug}/report-date`)

    expect(statusCode).toBe(statusCodes.ok)
  })

  test('Should tell a user without Animal Health Regulations they have no access first', async () => {
    const { statusCode, headers } = await open(
      AHR_URLS[0],
      authFor({ journeys: ['BR'] })
    )

    expect(statusCode).toBe(statusCodes.redirect)
    expect(headers.location).toBe(AUTH_PATHS.NO_ACCESS)
  })
})
