// Imported ahead of QuestionPageController, which cannot be the first engine
// page controller a module loads. See report-date-page-controller.js.
import {
  ReportDatePageController,
  reportingPeriodBackHref
} from '#/server/forms/controllers/report-date-page-controller.js'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'

import { ReportFileUploadPageController } from '#/server/forms/controllers/report-file-upload-page-controller.js'
import { statusCodes } from '#/server/common/constants/status-codes.js'
import { RESUBMISSION_KEY } from '#/server/forms/services/resubmission-state.js'
import { findReplacedSubmission } from '#/server/routes/previous-submissions/reported-months.js'

vi.mock('#/server/routes/previous-submissions/reported-months.js', () => ({
  findReplacedSubmission: vi.fn(() => Promise.resolve(null))
}))

const REPLACE_HREF = '/bat-rabies/replace-report'
const REPLACED = { referenceNumber: 'REF-OLD' }

const UPLOAD_HREF = '/bat-rabies/files-upload'
const CONTINUE_RESPONSE = { continued: true }

function buildUploadPage(rejected = []) {
  const page = Object.create(ReportFileUploadPageController.prototype)

  page.pageDef = { path: '/files-upload' }
  page.model = { basePath: 'bat-rabies' }
  page.rejectMisnamedFiles = vi.fn((_request, state) =>
    Promise.resolve({ state, rejected })
  )

  return page
}

function buildController(uploadPage) {
  const controller = Object.create(ReportDatePageController.prototype)

  controller.pageDef = { path: '/report-date' }
  controller.model = { basePath: 'bat-rabies', pages: [uploadPage] }

  return controller
}

// Stands in for the handler QuestionPageController would have run
function stubDefaultHandler() {
  const handler = vi.fn(() => Promise.resolve(CONTINUE_RESPONSE))

  vi.spyOn(
    QuestionPageController.prototype,
    'makePostRouteHandler'
  ).mockReturnValue(handler)

  return handler
}

function buildToolkit() {
  return {
    redirect: vi.fn((path) => ({ path, code: (code) => ({ path, code }) }))
  }
}

function buildRequest({ action = 'continue' } = {}) {
  return { payload: { action } }
}

function buildContext(overrides = {}) {
  return {
    state: { reportDate__month: 4, reportDate__year: 2024 },
    ...overrides
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('#reportingPeriodBackHref', () => {
  test('Should return to Submission Welcome from Bat rabies', () => {
    expect(reportingPeriodBackHref('bat-rabies')).toBe('/submission-welcome')
  })

  test('Should return to how to report from either Animal Health Regulations journey', () => {
    expect(reportingPeriodBackHref('animal-health-regulations')).toBe(
      '/animal-health-regulations/how-to-report'
    )
    expect(reportingPeriodBackHref('animal-health-regulations-web-form')).toBe(
      '/animal-health-regulations/how-to-report'
    )
  })
})

describe('#getBackLink', () => {
  const t = (key) => key

  test('Should link back out of the journey when it is the first page', () => {
    vi.spyOn(QuestionPageController.prototype, 'getBackLink').mockReturnValue(
      undefined
    )
    const controller = buildController(buildUploadPage())

    expect(controller.getBackLink({}, { paths: [] }, t)).toEqual({
      text: 'common.back',
      href: '/submission-welcome'
    })
  })

  test('Should keep the check-your-answers link when changing from there', () => {
    const fromSummary = {
      text: 'Go back to check answers',
      href: '/bat-rabies/summary'
    }

    vi.spyOn(QuestionPageController.prototype, 'getBackLink').mockReturnValue(
      fromSummary
    )
    const controller = buildController(buildUploadPage())

    expect(controller.getBackLink({}, { paths: [] }, t)).toBe(fromSummary)
  })
})

describe('#makePostRouteHandler', () => {
  test('Should send the user to the upload page when the new date invalidates a file', async () => {
    const uploadPage = buildUploadPage([{ uploadId: 'upload-1' }])
    const controller = buildController(uploadPage)
    const request = buildRequest()
    const context = buildContext()
    const h = buildToolkit()

    stubDefaultHandler()

    const response = await controller.makePostRouteHandler()(
      request,
      context,
      h
    )

    expect(uploadPage.rejectMisnamedFiles).toHaveBeenCalledWith(
      request,
      context.state
    )
    expect(h.redirect).toHaveBeenCalledWith(UPLOAD_HREF)
    expect(response).toEqual({
      path: UPLOAD_HREF,
      code: statusCodes.seeOther
    })
  })

  test('Should send the user to the upload page even when returning to check your answers', async () => {
    const uploadPage = buildUploadPage([{ uploadId: 'upload-1' }])
    const controller = buildController(uploadPage)
    const h = buildToolkit()

    stubDefaultHandler()

    const response = await controller.makePostRouteHandler()(
      {
        payload: { action: 'continue' },
        query: { returnUrl: '/bat-rabies/summary' }
      },
      buildContext(),
      h
    )

    expect(response.path).toBe(UPLOAD_HREF)
  })

  test('Should carry on as normal when the stored file still matches', async () => {
    const uploadPage = buildUploadPage()
    const controller = buildController(uploadPage)
    const h = buildToolkit()

    const handler = stubDefaultHandler()

    const response = await controller.makePostRouteHandler()(
      buildRequest(),
      buildContext(),
      h
    )

    expect(handler).toHaveBeenCalled()
    expect(uploadPage.rejectMisnamedFiles).toHaveBeenCalled()
    expect(response).toBe(CONTINUE_RESPONSE)
    expect(h.redirect).not.toHaveBeenCalled()
  })

  test('Should not touch uploaded files when the date failed validation', async () => {
    const uploadPage = buildUploadPage([{ uploadId: 'upload-1' }])
    const controller = buildController(uploadPage)
    const h = buildToolkit()

    stubDefaultHandler()

    const response = await controller.makePostRouteHandler()(
      buildRequest(),
      buildContext({ errors: [{ text: 'Enter a report date' }] }),
      h
    )

    expect(uploadPage.rejectMisnamedFiles).not.toHaveBeenCalled()
    expect(response).toBe(CONTINUE_RESPONSE)
  })

  test('Should not touch uploaded files on preview URL direct access', async () => {
    const uploadPage = buildUploadPage([{ uploadId: 'upload-1' }])
    const controller = buildController(uploadPage)

    stubDefaultHandler()

    const response = await controller.makePostRouteHandler()(
      buildRequest(),
      buildContext({ isForceAccess: true }),
      buildToolkit()
    )

    expect(uploadPage.rejectMisnamedFiles).not.toHaveBeenCalled()
    expect(response).toBe(CONTINUE_RESPONSE)
  })

  test('Should let save and exit take the user out of the journey', async () => {
    const uploadPage = buildUploadPage([{ uploadId: 'upload-1' }])
    const controller = buildController(uploadPage)

    stubDefaultHandler()

    const response = await controller.makePostRouteHandler()(
      buildRequest({ action: 'save-and-exit' }),
      buildContext(),
      buildToolkit()
    )

    expect(uploadPage.rejectMisnamedFiles).not.toHaveBeenCalled()
    expect(response).toBe(CONTINUE_RESPONSE)
  })

  describe('with a report already submitted for the month', () => {
    beforeEach(() => {
      findReplacedSubmission.mockResolvedValue(REPLACED)
    })

    afterEach(() => {
      findReplacedSubmission.mockResolvedValue(null)
    })

    test('Should ask the user to confirm replacing it before going on', async () => {
      const uploadPage = buildUploadPage([{ uploadId: 'upload-1' }])
      const controller = buildController(uploadPage)
      const request = buildRequest()
      const context = buildContext()

      stubDefaultHandler()

      const response = await controller.makePostRouteHandler()(
        request,
        context,
        buildToolkit()
      )

      expect(findReplacedSubmission).toHaveBeenCalledWith(
        request,
        expect.objectContaining({ code: 'BR' }),
        { month: 4, year: 2024 }
      )
      expect(response).toEqual({
        path: REPLACE_HREF,
        code: statusCodes.seeOther
      })
      // The upload page turns the file away when the user gets there
      expect(uploadPage.rejectMisnamedFiles).not.toHaveBeenCalled()
    })

    test('Should carry a change link back along', async () => {
      const controller = buildController(buildUploadPage())

      stubDefaultHandler()

      const response = await controller.makePostRouteHandler()(
        {
          payload: { action: 'continue' },
          query: { returnUrl: '/bat-rabies/summary' }
        },
        buildContext(),
        buildToolkit()
      )

      expect(response.path).toBe(
        `${REPLACE_HREF}?returnUrl=${encodeURIComponent('/bat-rabies/summary')}`
      )
    })

    test('Should not ask again once replacing the month is confirmed', async () => {
      const controller = buildController(buildUploadPage())

      stubDefaultHandler()

      const response = await controller.makePostRouteHandler()(
        buildRequest(),
        buildContext({
          state: {
            reportDate__month: 4,
            reportDate__year: 2024,
            [RESUBMISSION_KEY]: { reportMonth: '2024-04', replaces: 'REF-OLD' }
          }
        }),
        buildToolkit()
      )

      expect(findReplacedSubmission).not.toHaveBeenCalled()
      expect(response).toBe(CONTINUE_RESPONSE)
    })

    test('Should drop a replacement confirmed for another month, and ask again', async () => {
      const controller = buildController(buildUploadPage())
      const context = buildContext({
        state: {
          reportDate__month: 4,
          reportDate__year: 2024,
          [RESUBMISSION_KEY]: { reportMonth: '2024-03', replaces: 'REF-OLD' }
        }
      })

      controller.setState = vi.fn()
      stubDefaultHandler()

      const response = await controller.makePostRouteHandler()(
        buildRequest(),
        context,
        buildToolkit()
      )

      expect(controller.setState).toHaveBeenCalledWith(expect.anything(), {
        reportDate__month: 4,
        reportDate__year: 2024
      })
      expect(context.state).not.toHaveProperty(RESUBMISSION_KEY)
      expect(response.path).toBe(REPLACE_HREF)
    })
  })

  test('Should carry on as normal for a journey without an upload page', async () => {
    const controller = buildController({ path: '/somewhere-else' })

    stubDefaultHandler()

    const response = await controller.makePostRouteHandler()(
      buildRequest(),
      buildContext(),
      buildToolkit()
    )

    expect(response).toBe(CONTINUE_RESPONSE)
  })
})
