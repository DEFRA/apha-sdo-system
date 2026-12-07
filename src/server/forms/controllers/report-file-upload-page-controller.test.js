import { FileUploadPageController } from '@defra/forms-engine-plugin/controllers/FileUploadPageController.js'

import {
  MAX_FILES_TEXT,
  ReportFileUploadPageController,
  findReportFileUploadPage,
  resubmissionContentOf
} from '#/server/forms/controllers/report-file-upload-page-controller.js'
import { RESUBMISSION_KEY } from '#/server/forms/services/resubmission-state.js'

const UPLOAD_PATH = '/files-upload'
const FIELD_NAME = 'supportingDocuments'

function buildFile(filename) {
  return {
    uploadId: `upload-${filename}`,
    status: { form: { file: { fileId: filename, filename } } }
  }
}

// The MonthYearField holds its inputs flat in state, never as an object
function buildState({ month = 3, year = 2024, files = [] } = {}) {
  return {
    reportDate__month: month,
    reportDate__year: year,
    [FIELD_NAME]: files,
    upload: { [UPLOAD_PATH]: { files, upload: { uploadId: 'upload-1' } } }
  }
}

// The engine's constructor needs a whole FormModel, so build the instance from
// the prototype and give it only what these methods reach for.
function buildController() {
  const controller = Object.create(ReportFileUploadPageController.prototype)

  // path and href are getters over pageDef and model
  controller.pageDef = { path: UPLOAD_PATH }
  controller.model = { basePath: 'bat-rabies' }
  controller.fileUpload = { name: FIELD_NAME }
  controller.setState = vi.fn((_request, state) => Promise.resolve(state))

  return controller
}

function buildRequest({ flashed } = {}) {
  const cacheService = {
    getFlash: vi.fn(() => flashed),
    setFlash: vi.fn()
  }

  return {
    cacheService,
    request: {
      server: { plugins: { 'forms-engine-plugin': { cacheService } } }
    }
  }
}

function flashedErrors(cacheService) {
  return cacheService.setFlash.mock.calls.at(0)?.at(1).errors
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('#rejectMisnamedFiles', () => {
  test.each([
    '2024-03.xlsx',
    '2024-03-1.xls',
    '2024-03-part2.xls',
    '2024-03 BR Report.xls',
    '2024-03-BR-Report.xls'
  ])(
    'Should keep a file whose name includes the report date (%s)',
    async (filename) => {
      const controller = buildController()
      const file = buildFile(filename)
      const state = buildState({ files: [file] })
      const { request, cacheService } = buildRequest()

      const result = await controller.rejectMisnamedFiles(request, state)

      expect(result.rejected).toEqual([])
      expect(result.state.upload[UPLOAD_PATH].files).toEqual([file])
      expect(controller.setState).not.toHaveBeenCalled()
      expect(cacheService.setFlash).not.toHaveBeenCalled()
    }
  )

  test('Should drop a misnamed file from state and save it', async () => {
    const controller = buildController()
    const state = buildState({ files: [buildFile('April2024.xlsx')] })
    const { request } = buildRequest()

    const result = await controller.rejectMisnamedFiles(request, state)

    expect(result.rejected).toHaveLength(1)
    expect(result.state.upload[UPLOAD_PATH].files).toEqual([])
    expect(result.state[FIELD_NAME]).toEqual([])
    expect(controller.setState).toHaveBeenCalledWith(request, result.state)
  })

  test('Should flash an error against the upload component', async () => {
    const controller = buildController()
    const state = buildState({ files: [buildFile('April2024.xlsx')] })
    const { request, cacheService } = buildRequest()

    await controller.rejectMisnamedFiles(request, state)

    expect(flashedErrors(cacheService)).toEqual([
      {
        path: [FIELD_NAME],
        href: `#${FIELD_NAME}`,
        name: FIELD_NAME,
        text: '‘April2024.xlsx’ must include ‘2024-03’'
      }
    ])
  })

  test('Should keep the matching files of a mixed batch and report the rest', async () => {
    const controller = buildController()
    const matching = buildFile('2024-03.csv')
    const state = buildState({
      files: [matching, buildFile('April2024.xlsx'), buildFile('report.xlsx')]
    })
    const { request, cacheService } = buildRequest()

    const result = await controller.rejectMisnamedFiles(request, state)

    expect(result.rejected).toHaveLength(2)
    expect(result.state.upload[UPLOAD_PATH].files).toEqual([matching])
    expect(flashedErrors(cacheService).map(({ text }) => text)).toEqual([
      '‘April2024.xlsx’ must include ‘2024-03’',
      '‘report.xlsx’ must include ‘2024-03’'
    ])
  })

  test('Should keep errors the engine has already flashed this request', async () => {
    const controller = buildController()
    const state = buildState({ files: [buildFile('April2024.xlsx')] })
    const virusError = {
      path: [FIELD_NAME],
      href: `#${FIELD_NAME}`,
      name: FIELD_NAME,
      text: 'The selected file contains a virus'
    }
    const { request, cacheService } = buildRequest({
      flashed: { errors: [virusError] }
    })

    await controller.rejectMisnamedFiles(request, state)

    expect(flashedErrors(cacheService)).toEqual([
      virusError,
      expect.objectContaining({
        text: '‘April2024.xlsx’ must include ‘2024-03’'
      })
    ])
  })

  test('Should leave state alone when there is no report date to check against', async () => {
    const controller = buildController()
    const file = buildFile('April2024.xlsx')
    const state = buildState({ files: [file] })
    const { request, cacheService } = buildRequest()

    delete state.reportDate__month
    delete state.reportDate__year

    const result = await controller.rejectMisnamedFiles(request, state)

    expect(result.rejected).toEqual([])
    expect(result.state.upload[UPLOAD_PATH].files).toEqual([file])
    expect(controller.setState).not.toHaveBeenCalled()
    expect(cacheService.setFlash).not.toHaveBeenCalled()
  })
})

describe('#getState', () => {
  test('Should turn away a misnamed file the engine has just added', async () => {
    const controller = buildController()
    const state = buildState({ files: [buildFile('April2024.xlsx')] })
    // What the engine returns once the misnamed file is gone: no files, and a
    // fresh upload initiated for the freed slot
    const refreshed = buildState({ files: [] })
    const { request, cacheService } = buildRequest()

    vi.spyOn(FileUploadPageController.prototype, 'getState')
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce(refreshed)

    const result = await controller.getState(request)

    expect(FileUploadPageController.prototype.getState).toHaveBeenCalledWith(
      request
    )
    expect(state.upload[UPLOAD_PATH].files).toEqual([])
    expect(cacheService.setFlash).toHaveBeenCalled()

    // The state handed back is the engine's second look, so the page renders
    // with an upload to post to rather than "maximum number of files"
    expect(FileUploadPageController.prototype.getState).toHaveBeenCalledTimes(2)
    expect(result).toBe(refreshed)
  })

  test('Should return the engine state untouched when the file matches', async () => {
    const controller = buildController()
    const file = buildFile('2024-03.xlsx')
    const state = buildState({ files: [file] })
    const { request } = buildRequest()

    vi.spyOn(FileUploadPageController.prototype, 'getState').mockResolvedValue(
      state
    )

    const result = await controller.getState(request)

    expect(result).toBe(state)
    expect(result.upload[UPLOAD_PATH].files).toEqual([file])
    // No rejection, so no second look at the engine state
    expect(FileUploadPageController.prototype.getState).toHaveBeenCalledTimes(1)
  })
})

describe('#getViewModel', () => {
  function buildViewModel(hint) {
    return {
      formComponent: { model: { id: FIELD_NAME, hint } }
    }
  }

  test('Should tell users what to name the file', () => {
    const controller = buildController()
    const viewModel = buildViewModel({ text: 'Only csv, xls and xlsx.' })

    vi.spyOn(
      FileUploadPageController.prototype,
      'getViewModel'
    ).mockReturnValue(viewModel)

    const result = controller.getViewModel({}, { state: buildState() }, {})

    expect(result.formComponent.model.hint).toEqual({
      html: 'The name of your file must include the year and month that your report covers in figures and a hyphen, for example: ‘Report-2024-03.xlsx’.<br>Only csv, xls and xlsx.'
    })
  })

  test('Should say how to change the file once the one allowed is attached', () => {
    const controller = buildController()

    vi.spyOn(
      FileUploadPageController.prototype,
      'getViewModel'
    ).mockReturnValue(buildViewModel(undefined))

    const result = controller.getViewModel({}, { state: buildState() }, {})

    expect(result.maxFilesText).toBe(
      'Maximum number of files is 1. Remove the uploaded file to upload a different one.'
    )
    expect(result.maxFilesText).toBe(MAX_FILES_TEXT)
  })

  test('Should add a hint when the component has none', () => {
    const controller = buildController()

    vi.spyOn(
      FileUploadPageController.prototype,
      'getViewModel'
    ).mockReturnValue(buildViewModel(undefined))

    const result = controller.getViewModel({}, { state: buildState() }, {})

    expect(result.formComponent.model.hint).toEqual({
      html: 'The name of your file must include the year and month that your report covers in figures and a hyphen, for example: ‘Report-2024-03.xlsx’.'
    })
  })

  test('Should leave the hint alone when the report date is unknown', () => {
    const controller = buildController()
    const hint = { text: 'Only csv, xls and xlsx.' }

    vi.spyOn(
      FileUploadPageController.prototype,
      'getViewModel'
    ).mockReturnValue(buildViewModel(hint))

    const result = controller.getViewModel({}, { state: {} }, {})

    expect(result.formComponent.model.hint).toEqual(hint)
  })

  describe('a resubmission, its replacement confirmed for the month', () => {
    const confirmed = { reportMonth: '2024-03', replaces: 'REF-OLD' }

    function viewModelFor(state) {
      vi.spyOn(
        FileUploadPageController.prototype,
        'getViewModel'
      ).mockReturnValue({
        ...buildViewModel(undefined),
        pageTitle: 'Upload your report'
      })

      return buildController().getViewModel({}, { state }, {})
    }

    test('Should head the page with the month and name the report the file replaces', () => {
      const result = viewModelFor({
        ...buildState(),
        [RESUBMISSION_KEY]: confirmed
      })

      expect(result.pageTitle).toBe('Resubmit your report for March 2024')
      expect(result.resubmissionText).toBe(
        'This is a resubmission for March 2024. The data in the file you upload will replace all the data in report REF-OLD.'
      )
    })

    test('Should name only the month when no report holds its data', () => {
      expect(
        resubmissionContentOf({
          ...buildState(),
          [RESUBMISSION_KEY]: { ...confirmed, replaces: null }
        })
      ).toEqual({
        heading: 'Resubmit your report for March 2024',
        text: 'This is a resubmission for March 2024.'
      })
    })

    test('Should be an ordinary upload once the month has been changed', () => {
      const result = viewModelFor({
        ...buildState({ month: 4 }),
        [RESUBMISSION_KEY]: confirmed
      })

      expect(result.pageTitle).toBe('Upload your report')
      expect(result.resubmissionText).toBeNull()
    })

    test('Should be an ordinary upload without a replacement confirmed', () => {
      expect(resubmissionContentOf(buildState())).toBeNull()
    })
  })
})

describe('#findReportFileUploadPage', () => {
  test('Should find the upload page among the pages of a journey', () => {
    const uploadPage = buildController()
    const model = { pages: [{ path: '/report-date' }, uploadPage] }

    expect(findReportFileUploadPage(model)).toBe(uploadPage)
  })

  test('Should return undefined when a journey has no upload page', () => {
    expect(
      findReportFileUploadPage({ pages: [{ path: '/report-date' }] })
    ).toBeUndefined()
    expect(findReportFileUploadPage(undefined)).toBeUndefined()
  })
})
