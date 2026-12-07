import { Readable } from 'node:stream'

import { config } from '#/config/config.js'
import { reportTypesByCode } from '#/server/forms/report-types.js'
import { azureStorageService } from '#/server/upload/services/azure-storage-service.js'
import {
  loadPreviousWebFormEntries,
  submissionJsonBlobName
} from './previous-web-form-entries.js'

vi.mock(
  '#/server/upload/services/azure-storage-service.js',
  async (importOriginal) => {
    const original = await importOriginal()

    return {
      ...original,
      azureStorageService: {
        ...original.azureStorageService,
        downloadFile: vi.fn()
      }
    }
  }
)

const ahr = reportTypesByCode.get('AHR')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/

// The entries as submission.json holds them: answers as given, counts as text
const SUBMITTED_ENTRIES = [
  {
    pathogen: 'Tritrichomonas foetus',
    species: 'Other',
    otherSpecies: 'Alpaca',
    country: 'England',
    submissionsWithQualifyingTest: '12',
    submissionsWithPositiveSamples: '3',
    positiveSamples: '5'
  },
  {
    pathogen: 'Tritrichomonas foetus',
    species: 'Domestic cattle',
    country: 'Wales',
    // More positive submissions than submissions tested: asked again
    submissionsWithQualifyingTest: '1',
    submissionsWithPositiveSamples: '4',
    positiveSamples: '4'
  }
]

function submissionJson(overrides = {}) {
  return {
    referenceNumber: 'REF-OLD',
    form: 'animal-health-regulations-web-form',
    processName: 'AHR',
    organisationId: 'Test Lab 1',
    reportMonthYear: 'August 2026',
    entries: SUBMITTED_ENTRIES,
    ...overrides
  }
}

function stored(record) {
  azureStorageService.downloadFile.mockImplementation(async () => ({
    success: true,
    stream: Readable.from([Buffer.from(JSON.stringify(record))])
  }))
}

function createRequest(organisationId = 'TestLab1') {
  return {
    auth: { credentials: { user: { id: 'user-1', organisationId } } },
    logger: { warn: vi.fn() }
  }
}

describe('#loadPreviousWebFormEntries', () => {
  beforeEach(() => {
    config.set('azure.storage.enabled', true)
  })

  afterEach(() => {
    config.reset('azure.storage.enabled')
  })

  test('Should read the record from the landing zone, by the reference', async () => {
    stored(submissionJson())

    await loadPreviousWebFormEntries(createRequest(), ahr, 'REF-OLD')

    expect(azureStorageService.downloadFile).toHaveBeenCalledWith(
      'REF-OLD',
      submissionJsonBlobName('REF-OLD')
    )
    expect(submissionJsonBlobName('REF-OLD')).toMatch(
      /(^|\/)REF-OLD\/submission\.json$/
    )
  })

  test('Should turn each entry back into form state, under a new id', async () => {
    stored(submissionJson())

    const entries = await loadPreviousWebFormEntries(
      createRequest(),
      ahr,
      'REF-OLD'
    )

    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({
      itemId: expect.stringMatching(UUID),
      added: true,
      pathogen: 'Tritrichomonas foetus',
      species: 'Other',
      otherSpecies: 'Alpaca',
      country: 'England',
      submissionsWithQualifyingTest: 12,
      submissionsWithPositiveSamples: 3,
      positiveSamples: 5
    })
    expect(entries[1].itemId).not.toBe(entries[0].itemId)
  })

  test('Should leave out answers the form would refuse, so they are asked again', async () => {
    stored(submissionJson())

    const [, inconsistent] = await loadPreviousWebFormEntries(
      createRequest(),
      ahr,
      'REF-OLD'
    )

    expect(inconsistent).not.toHaveProperty('added')
    expect(inconsistent).toEqual(
      expect.objectContaining({
        pathogen: 'Tritrichomonas foetus',
        species: 'Domestic cattle',
        country: 'Wales'
      })
    )
  })

  test('Should not read back another lab’s report', async () => {
    stored(submissionJson({ organisationId: 'Another Lab' }))
    const request = createRequest()

    expect(await loadPreviousWebFormEntries(request, ahr, 'REF-OLD')).toBeNull()
    expect(request.logger.warn).toHaveBeenCalled()
  })

  test('Should not read back an uploaded report', async () => {
    stored(submissionJson({ form: 'animal-health-regulations' }))

    expect(
      await loadPreviousWebFormEntries(createRequest(), ahr, 'REF-OLD')
    ).toBeNull()
  })

  test('Should find nothing when the record is not there', async () => {
    azureStorageService.downloadFile.mockResolvedValue({ success: false })

    expect(
      await loadPreviousWebFormEntries(createRequest(), ahr, 'REF-OLD')
    ).toBeNull()
  })

  test('Should log and find nothing when the record cannot be read', async () => {
    azureStorageService.downloadFile.mockRejectedValue(new Error('Azure down'))
    const request = createRequest()

    expect(await loadPreviousWebFormEntries(request, ahr, 'REF-OLD')).toBeNull()
    expect(request.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ referenceNumber: 'REF-OLD' }),
      'Submitted web form report could not be read'
    )
  })

  test('Should not look when Azure is off', async () => {
    config.set('azure.storage.enabled', false)

    expect(
      await loadPreviousWebFormEntries(createRequest(), ahr, 'REF-OLD')
    ).toBeNull()
    expect(azureStorageService.downloadFile).not.toHaveBeenCalled()
  })
})
