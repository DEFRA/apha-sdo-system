import { config } from '#/config/config.js'
import {
  getLabDetails,
  getLabDiagnosticTests,
  getLabDiagnosticTestsRecord,
  markLabDiagnosticTestsAccepted,
  recordLabDiagnosticTests,
  registerLabDiagnosticTestsStore
} from './lab-diagnostic-tests.js'
import { testsByKey } from './qualifying-tests.js'

const ONE_YEAR_MS = 31536000000

const LABORATORY_DETAILS = {
  addressLine1: 'Y Buarth',
  addressLine2: null,
  townOrCity: 'Aberystwyth',
  county: 'Ceredigion',
  postcode: 'SY23 1ND',
  ukasAccreditationNumber: '9934'
}

// The same details as the record keeps them: blank fields left out
const STORED_LABORATORY_DETAILS = {
  addressLine1: 'Y Buarth',
  townOrCity: 'Aberystwyth',
  county: 'Ceredigion',
  postcode: 'SY23 1ND',
  ukasAccreditationNumber: '9934'
}

const mycoplasmaPcr = testsByKey.get('mycoplasma-pcr')
const bhvFat = testsByKey.get('bhv-fat')

const SUBMISSION = {
  referenceNumber: 'DT1-AAA-111',
  submittedAt: '2026-11-30T10:00:00.000Z'
}

/**
 * A cache policy that keeps what it is given, as catbox does
 */
function createCache() {
  const values = new Map()

  return {
    values,
    get: vi.fn(async (key) => values.get(key) ?? null),
    set: vi.fn(async (key, value) => {
      values.set(key, structuredClone(value))
    })
  }
}

/**
 * A request from a user of the given lab (the Entra lab code, read as the
 * lab's name), served by an instance sharing the given cache
 */
function createRequest({ lab = 'TestLab1', cache = createCache() } = {}) {
  return {
    auth: { credentials: { user: { id: 'user-id', organisationId: lab } } },
    server: { app: { labDiagnosticTests: cache } },
    logger: { warn: vi.fn(), error: vi.fn() },
    app: {}
  }
}

describe('lab diagnostic tests store', () => {
  test("Should keep each lab's record in a segment of the shared cache for a year", () => {
    const policy = createCache()
    const server = { app: {}, cache: vi.fn().mockReturnValue(policy) }

    registerLabDiagnosticTestsStore(server)

    expect(server.cache).toHaveBeenCalledWith({
      cache: config.get('session.cache.name'),
      segment: 'labDiagnosticTests',
      expiresIn: ONE_YEAR_MS
    })
    expect(server.app.labDiagnosticTests).toBe(policy)
  })

  describe('recordLabDiagnosticTests', () => {
    const selections = [
      { test: mycoplasmaPcr, accreditation: 'Yes' },
      { test: bhvFat, accreditation: 'Unknown' }
    ]

    test("Should keep the submission under the lab's name, not accepted yet, with its tests by key and its details", async () => {
      const cache = createCache()

      await recordLabDiagnosticTests(createRequest({ cache }), {
        submission: SUBMISSION,
        selections,
        laboratoryDetails: LABORATORY_DETAILS
      })

      expect([...cache.values]).toEqual([
        [
          'Test Lab 1',
          {
            referenceNumber: 'DT1-AAA-111',
            submittedAt: '2026-11-30T10:00:00.000Z',
            accepted: false,
            tests: { 'mycoplasma-pcr': 'Yes', 'bhv-fat': 'Unknown' },
            laboratoryDetails: STORED_LABORATORY_DETAILS
          }
        ]
      ])
    })

    test('Should be read back by the same request', async () => {
      const request = createRequest()

      expect(await getLabDiagnosticTests(request)).toBeNull()

      await recordLabDiagnosticTests(request, {
        submission: SUBMISSION,
        selections,
        laboratoryDetails: LABORATORY_DETAILS
      })

      expect(await getLabDiagnosticTests(request)).toEqual(selections)
      expect(await getLabDetails(request)).toEqual(LABORATORY_DETAILS)
    })

    test('Should be read back by every user of the lab, whoever submitted it', async () => {
      const cache = createCache()

      await recordLabDiagnosticTests(createRequest({ cache }), {
        submission: SUBMISSION,
        selections,
        laboratoryDetails: LABORATORY_DETAILS
      })

      const anotherUser = createRequest({ cache })

      expect(await getLabDiagnosticTests(anotherUser)).toEqual(selections)
      expect(await getLabDetails(anotherUser)).toEqual(LABORATORY_DETAILS)
      expect(
        await getLabDiagnosticTests(createRequest({ cache, lab: 'TestLab2' }))
      ).toBeNull()
    })

    test('Should replace an accepted submission with the new one, not accepted yet', async () => {
      const cache = createCache()

      cache.values.set('Test Lab 1', {
        referenceNumber: 'OLD-REF',
        accepted: true,
        tests: { 'bhv-fat': 'Yes' }
      })

      await recordLabDiagnosticTests(createRequest({ cache }), {
        submission: SUBMISSION,
        selections: [{ test: mycoplasmaPcr, accreditation: 'No' }],
        laboratoryDetails: LABORATORY_DETAILS
      })

      expect(cache.values.get('Test Lab 1')).toEqual(
        expect.objectContaining({
          referenceNumber: 'DT1-AAA-111',
          accepted: false,
          tests: { 'mycoplasma-pcr': 'No' }
        })
      )
    })

    test('Should keep nothing for a user without a lab', async () => {
      const cache = createCache()
      const request = createRequest({ cache, lab: null })

      await recordLabDiagnosticTests(request, {
        submission: SUBMISSION,
        selections,
        laboratoryDetails: LABORATORY_DETAILS
      })

      expect(cache.set).not.toHaveBeenCalled()
      expect(await getLabDiagnosticTests(request)).toBeNull()
    })

    test('Should log, not throw, when it cannot be kept', async () => {
      const cache = createCache()
      const failure = new Error('Redis unavailable')
      cache.set.mockRejectedValue(failure)
      const request = createRequest({ cache })

      await expect(
        recordLabDiagnosticTests(request, {
          submission: SUBMISSION,
          selections,
          laboratoryDetails: LABORATORY_DETAILS
        })
      ).resolves.toBeUndefined()
      expect(request.logger.error).toHaveBeenCalledWith(
        { err: failure, referenceNumber: 'DT1-AAA-111' },
        "The lab's diagnostic tests could not be kept"
      )
    })
  })

  describe('getLabDiagnosticTestsRecord', () => {
    test('Should read nothing when nothing is kept, or without a cache', async () => {
      expect(await getLabDiagnosticTestsRecord(createRequest())).toBeNull()
      expect(
        await getLabDiagnosticTestsRecord({ ...createRequest(), server: {} })
      ).toBeNull()
    })

    test.each([
      ['a string', 'DT1-AAA-111'],
      ['a list', [{ referenceNumber: 'DT1-AAA-111' }]],
      ['a record without a reference', { accepted: true }]
    ])('Should read nothing from %s', async (_description, value) => {
      const cache = createCache()

      cache.values.set('Test Lab 1', value)

      expect(
        await getLabDiagnosticTestsRecord(createRequest({ cache }))
      ).toBeNull()
    })

    test('Should read once per request', async () => {
      const cache = createCache()
      const request = createRequest({ cache })

      cache.values.set('Test Lab 1', { referenceNumber: 'DT1-AAA-111' })

      const first = await getLabDiagnosticTestsRecord(request)

      cache.values.delete('Test Lab 1')

      expect(await getLabDiagnosticTestsRecord(request)).toBe(first)
      expect(cache.get).toHaveBeenCalledTimes(1)
    })

    test('Should log and read nothing when it cannot be read', async () => {
      const cache = createCache()
      const failure = new Error('Redis unavailable')
      cache.get.mockRejectedValue(failure)
      const request = createRequest({ cache })

      expect(await getLabDiagnosticTestsRecord(request)).toBeNull()
      expect(request.logger.warn).toHaveBeenCalledWith(
        { err: failure },
        "The lab's diagnostic tests could not be read"
      )
    })
  })

  describe('getLabDiagnosticTests', () => {
    function requestWithTests(tests) {
      const cache = createCache()

      cache.values.set('Test Lab 1', { referenceNumber: 'DT1-AAA-111', tests })

      return createRequest({ cache })
    }

    test("Should read the lab's tests in catalogue order, whatever order they were kept in", async () => {
      expect(
        await getLabDiagnosticTests(
          requestWithTests({ 'bhv-fat': 'No', 'mycoplasma-pcr': 'Yes' })
        )
      ).toEqual([
        { test: mycoplasmaPcr, accreditation: 'Yes' },
        { test: bhvFat, accreditation: 'No' }
      ])
    })

    test('Should drop tests no longer in the catalogue and accreditations no longer offered', async () => {
      expect(
        await getLabDiagnosticTests(
          requestWithTests({
            'bhv-fat': 'Yes',
            'retired-test': 'Yes',
            'mycoplasma-pcr': 'Not applicable'
          })
        )
      ).toEqual([{ test: bhvFat, accreditation: 'Yes' }])
    })

    test.each([
      ['nothing usable', { 'retired-test': 'Yes' }],
      ['no tests', undefined],
      ['tests that are not a record', 'bhv-fat']
    ])('Should read none from %s', async (_description, tests) => {
      expect(await getLabDiagnosticTests(requestWithTests(tests))).toBeNull()
    })
  })

  describe('getLabDetails', () => {
    function requestWithDetails(laboratoryDetails) {
      const cache = createCache()

      cache.values.set('Test Lab 1', {
        referenceNumber: 'DT1-AAA-111',
        laboratoryDetails
      })

      return createRequest({ cache })
    }

    test("Should read the lab's details, with the fields it has no text for as null", async () => {
      expect(
        await getLabDetails(requestWithDetails(STORED_LABORATORY_DETAILS))
      ).toEqual(LABORATORY_DETAILS)
    })

    test('Should drop fields that are not text or not asked for', async () => {
      expect(
        await getLabDetails(
          requestWithDetails({
            addressLine1: 'Y Buarth',
            townOrCity: 42,
            laboratoryName: 'X'
          })
        )
      ).toEqual({
        addressLine1: 'Y Buarth',
        addressLine2: null,
        townOrCity: null,
        county: null,
        postcode: null,
        ukasAccreditationNumber: null
      })
    })

    test.each([
      ['no details', undefined],
      ['details that are not a record', 'Y Buarth'],
      ['details without text', { addressLine1: 42 }]
    ])('Should read nothing from %s', async (_description, details) => {
      expect(await getLabDetails(requestWithDetails(details))).toBeNull()
    })
  })

  describe('markLabDiagnosticTestsAccepted', () => {
    test('Should mark the kept submission accepted, keeping its tests and details', async () => {
      const cache = createCache()
      const request = createRequest({ cache })

      await recordLabDiagnosticTests(request, {
        submission: SUBMISSION,
        selections: [{ test: bhvFat, accreditation: 'Yes' }],
        laboratoryDetails: LABORATORY_DETAILS
      })
      await markLabDiagnosticTestsAccepted(request, SUBMISSION)

      expect(cache.values.get('Test Lab 1')).toEqual({
        referenceNumber: 'DT1-AAA-111',
        submittedAt: '2026-11-30T10:00:00.000Z',
        accepted: true,
        tests: { 'bhv-fat': 'Yes' },
        laboratoryDetails: STORED_LABORATORY_DETAILS
      })
      expect(await getLabDiagnosticTestsRecord(request)).toEqual(
        expect.objectContaining({ accepted: true })
      )
    })

    test('Should keep a submission only the API knows of as accepted, without tests or details', async () => {
      const cache = createCache()

      await markLabDiagnosticTestsAccepted(createRequest({ cache }), SUBMISSION)

      expect(cache.values.get('Test Lab 1')).toEqual({
        referenceNumber: 'DT1-AAA-111',
        submittedAt: '2026-11-30T10:00:00.000Z',
        accepted: true
      })
    })

    test('Should leave a newer submission as it is', async () => {
      const cache = createCache()
      const newer = {
        referenceNumber: 'NEWER-REF',
        submittedAt: '2026-11-30T10:05:00.000Z',
        accepted: false
      }

      cache.values.set('Test Lab 1', newer)

      await markLabDiagnosticTestsAccepted(createRequest({ cache }), SUBMISSION)

      expect(cache.set).not.toHaveBeenCalled()
      expect(cache.values.get('Test Lab 1')).toEqual(newer)
    })

    test('Should log, not throw, when it cannot be kept', async () => {
      const cache = createCache()
      cache.set.mockRejectedValue(new Error('Redis unavailable'))
      const request = createRequest({ cache })

      await expect(
        markLabDiagnosticTestsAccepted(request, SUBMISSION)
      ).resolves.toBeUndefined()
      expect(request.logger.error).toHaveBeenCalledTimes(1)
    })
  })
})
