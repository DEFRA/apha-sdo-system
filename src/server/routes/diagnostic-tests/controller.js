import { generateUniqueReference } from '@defra/forms-engine-plugin/engine/referenceNumbers.js'

import { canUpdateDiagnosticTests } from '#/server/auth/report-access.js'
import { POST_SIGN_IN_PATH } from '#/server/auth/auth-constants.js'
import { statusCodes } from '#/server/common/constants/status-codes.js'
import {
  diagnosticTestsSubmissionType,
  reportTypesByCode
} from '#/server/forms/report-types.js'
import { submissionIdentity } from '#/server/forms/services/submission-identity.js'
import { reportMonthYearLabel } from '#/server/forms/validation/report-file-name.js'

import {
  ACCREDITATION_OPTIONS,
  pathogenText,
  pathogens,
  tests,
  testsByKey
} from './qualifying-tests.js'
import { deliverDiagnosticTestsSubmission } from './diagnostic-tests-output.js'
import {
  buildDiagnosticTestsWorkbook,
  diagnosticTestsFileName
} from './diagnostic-tests-workbook.js'
import {
  getLabDiagnosticTests,
  getLabDiagnosticTestsRecord,
  recordLabDiagnosticTests
} from './lab-diagnostic-tests.js'
import {
  LABORATORY_DETAILS_PATH,
  buildLaboratoryDetailsRecord,
  clearJourneyLaboratoryDetails,
  getJourneyLaboratoryDetails
} from './laboratory-details.js'

export const DIAGNOSTIC_TESTS_PATH = '/diagnostic-tests'
export const DIAGNOSTIC_TESTS_TITLE =
  'Which qualifying tests do you have in use?'

export const DIAGNOSTIC_TESTS_CONFIRMATION_PATH =
  '/diagnostic-tests/confirmation'
export const DIAGNOSTIC_TESTS_CONFIRMATION_TITLE = 'Diagnostic tests submitted'

// The reference of the last submission, kept in the session (not flashed) so
// that refreshing the confirmation still shows it, as the report journeys'
// confirmation does
const CONFIRMATION_SESSION_KEY = 'diagnosticTestsConfirmation'

// The last line of the report journeys' guidance (see report-journey.js)
const SUBMISSION_GUIDANCE = 'We will contact you if we need more information.'

// The report held back until the pipeline accepts the tests (see
// diagnostic-tests-gate.js)
const REPORTING_GUIDANCE = `You can submit a ‘${reportTypesByCode.get('AHR').title}’ once your diagnostic tests have been accepted. This usually takes a few minutes.`

// `form` and `processName` of the record, the way a report journey's slug and
// report type code fill them (see src/server/forms/services/output-service.js)
export const DIAGNOSTIC_TESTS_FORM = diagnosticTestsSubmissionType.slug
export const DIAGNOSTIC_TESTS_PROCESS_NAME = diagnosticTestsSubmissionType.code

// The checkboxes share one name, so the payload carries the ticked tests as
// one value or an array of them; each test's select is named after its key
const TESTS_FIELD = 'tests'
const ACCREDITATION_FIELD_PREFIX = 'accreditation-'

// The element the "no test ticked" error points at: the group wrapping the
// accordion, since that error belongs to no single section
export const TESTS_GROUP_ID = 'tests'

export const NO_TESTS_ERROR = 'Select at least one qualifying test'
const ACCREDITATION_PLACEHOLDER = 'Select'

/**
 * The id and name of a test's accreditation select
 * @param {{ key: string }} test - an entry of the catalogue
 */
export function accreditationFieldId(test) {
  return `${ACCREDITATION_FIELD_PREFIX}${test.key}`
}

/**
 * Named after the test and its pathogen, since several pathogens share test
 * names (PCR) and the error summary lists every message together
 * @param {{ name: string, pathogen: { name: string, text?: string } }} test - an entry of the catalogue
 */
export function accreditationError(test) {
  return `Select the UKAS accreditation for ${test.name} (${pathogenText(test.pathogen)})`
}

/**
 * The tests ticked in a posted form, each with the accreditation chosen for
 * it, in catalogue order. Values that name no test are ignored: they were
 * never offered. A select left on its placeholder reads as null.
 * @param {Record<string, unknown>} [payload] - request.payload
 * @returns {{ test: object, accreditation: string | null }[]}
 */
export function parseDiagnosticTestsPayload(payload = {}) {
  const ticked = new Set(
    [payload[TESTS_FIELD]]
      .flat()
      .filter((value) => typeof value === 'string' && testsByKey.has(value))
  )

  return tests
    .filter((test) => ticked.has(test.key))
    .map((test) => {
      const accreditation = payload[accreditationFieldId(test)]

      return {
        test,
        accreditation:
          typeof accreditation === 'string' && accreditation !== ''
            ? accreditation
            : null
      }
    })
}

/**
 * The errors of a set of selections, as error summary items: at least one
 * test must be ticked, and every ticked test needs one of the offered
 * accreditations.
 * @param {{ test: object, accreditation: string | null }[]} selections
 * @returns {{ href: string, text: string }[]}
 */
export function validateDiagnosticTests(selections) {
  if (selections.length === 0) {
    return [{ href: `#${TESTS_GROUP_ID}`, text: NO_TESTS_ERROR }]
  }

  return selections
    .filter(
      ({ accreditation }) => !ACCREDITATION_OPTIONS.includes(accreditation)
    )
    .map(({ test }) => ({
      href: `#${accreditationFieldId(test)}`,
      text: accreditationError(test)
    }))
}

// The month the declaration was submitted, as a report records its month
// ("November 2026"). Taken from the same instant as submittedAt, in UTC, so
// the two cannot name different months.
function submissionMonthYear(now) {
  return reportMonthYearLabel({
    month: now.getUTCMonth() + 1,
    year: now.getUTCFullYear()
  })
}

/**
 * The record of a lab's details and qualifying tests, shaped like the
 * submission.json of a report (see src/server/forms/services/output-service.js)
 * with only the fields that apply: no notification email. It names the one
 * file of the submission, APHA's workbook filled in from the ticks (see
 * diagnostic-tests-workbook.js), and also carries the tests as one row each,
 * in catalogue order, so they can be read without opening the workbook.
 * `reportMonthYear` is the month of submission (see submissionMonthYear): a
 * diagnostic tests declaration has no report date of its own.
 * @param {{ provider?: string, id?: string, email?: string, name?: string, organisationId?: string, organisationName?: string }} [user] - the session user
 * @param {{ test: object, accreditation: string }[]} selections - validated selections
 * @param {Record<string, string | null>} [laboratoryDetails] - the laboratory details page's answers
 * @param {{ referenceNumber?: string, now?: Date }} [options] - fixed for tests
 */
export function buildDiagnosticTestsSubmission(
  user,
  selections,
  laboratoryDetails,
  { referenceNumber = generateUniqueReference(), now = new Date() } = {}
) {
  return {
    referenceNumber,
    form: DIAGNOSTIC_TESTS_FORM,
    processName: DIAGNOSTIC_TESTS_PROCESS_NAME,
    ...submissionIdentity(user),
    submittedAt: now.toISOString(),
    fileName: diagnosticTestsFileName(referenceNumber),
    reportMonthYear: submissionMonthYear(now),
    laboratoryDetails: buildLaboratoryDetailsRecord(user, laboratoryDetails),
    diagnosticTestsData: selections.map(({ test, accreditation }) => ({
      pathogen: test.pathogen.name,
      test: test.name,
      accreditation
    }))
  }
}

// The select's options: a placeholder that reads as "nothing chosen yet",
// then the accreditations, with the chosen one selected
function accreditationItems(selected) {
  return [
    { value: '', text: ACCREDITATION_PLACEHOLDER, selected: selected === null },
    ...ACCREDITATION_OPTIONS.map((option) => ({
      value: option,
      text: option,
      selected: option === selected
    }))
  ]
}

/**
 * What the template needs: one accordion section per pathogen, each test as
 * a checkbox with its accreditation select, and the errors. A section starts
 * collapsed and is only expanded when it holds a ticked test or an error, so
 * what needs attention is visible when the page comes back.
 */
function buildViewModel(selections = [], errors = []) {
  const selectionsByKey = new Map(
    selections.map((selection) => [selection.test.key, selection])
  )
  const errorsByHref = new Map(errors.map((error) => [error.href, error.text]))

  const sections = pathogens.map((pathogen) => {
    const items = pathogen.tests.map((test) => {
      const key = test.key
      const selection = selectionsByKey.get(key)
      const fieldId = accreditationFieldId(test)
      const accreditation = selection?.accreditation ?? null

      return {
        id: `test-${key}`,
        value: key,
        text: test.name,
        checked: Boolean(selection),
        accreditation: {
          id: fieldId,
          name: fieldId,
          items: accreditationItems(accreditation),
          errorMessage: errorsByHref.get(`#${fieldId}`) ?? null
        }
      }
    })

    return {
      key: pathogen.key,
      heading: pathogenText(pathogen),
      expanded: items.some(
        (item) => item.checked || item.accreditation.errorMessage
      ),
      items
    }
  })

  return {
    pageTitle: DIAGNOSTIC_TESTS_TITLE,
    backLink: { text: 'Back', href: LABORATORY_DETAILS_PATH },
    diagnosticTestsPath: DIAGNOSTIC_TESTS_PATH,
    laboratoryDetailsPath: LABORATORY_DETAILS_PATH,
    testsGroupId: TESTS_GROUP_ID,
    testsField: TESTS_FIELD,
    testsError: errorsByHref.get(`#${TESTS_GROUP_ID}`) ?? null,
    sections,
    errors
  }
}

function renderDiagnosticTests(h, selections, errors) {
  return h.view('diagnostic-tests/index', buildViewModel(selections, errors))
}

/**
 * A user without Animal Health Regulations is not offered the diagnostic
 * tests pages. They go back to Submission Welcome rather than seeing tests
 * they cannot report.
 * @param {import('@hapi/hapi').Request} request
 * @param {import('@hapi/hapi').ResponseToolkit} h
 */
export function redirectWithoutAnimalHealthRegulations(request, h) {
  if (canUpdateDiagnosticTests(request.auth.credentials?.user)) {
    return null
  }

  return h.redirect(POST_SIGN_IN_PATH)
}

/**
 * Opening the journey again ends the previous submission's confirmation.
 * @param {import('@hapi/hapi').Request} request
 */
export function endDiagnosticTestsConfirmation(request) {
  // Only cleared when set: clearing marks the session for saving
  if (request.yar.get(CONFIRMATION_SESSION_KEY)) {
    request.yar.clear(CONFIRMATION_SESSION_KEY)
  }
}

/**
 * "Which qualifying tests do you have in use?": the tests a lab uses for each
 * pathogen and whether each is UKAS accredited. Reached from the laboratory
 * details page by a user who can submit Animal Health Regulations; without
 * its answers in the session, or once the lab has submitted again since
 * they were given, the user is sent there first. The tests of the lab's
 * latest submission, when it has made one, are already ticked. Opening the
 * page ends the previous submission's confirmation.
 */
export const diagnosticTestsGetController = {
  async handler(request, h) {
    const refused = redirectWithoutAnimalHealthRegulations(request, h)

    if (refused) {
      return refused
    }

    endDiagnosticTestsConfirmation(request)

    if (
      !getJourneyLaboratoryDetails(
        request,
        await getLabDiagnosticTestsRecord(request)
      )
    ) {
      return h.redirect(LABORATORY_DETAILS_PATH)
    }

    return renderDiagnosticTests(
      h,
      (await getLabDiagnosticTests(request)) ?? []
    )
  }
}

/**
 * Continue: the ticked tests are validated and, once they pass, written into
 * APHA's workbook and delivered with the record of them and the laboratory
 * details to the Azure container under the reference number, as a report
 * is, and kept as the lab's latest diagnostic tests, not accepted yet (see
 * lab-diagnostic-tests.js): the lab's Animal Health Regulations reports are
 * held back until the pipeline accepts them (see diagnostic-tests-gate.js).
 * The user is then sent to the confirmation. A failed delivery
 * surfaces as the service's error page, as it does for a report, and
 * nothing is kept. Without the laboratory details in the session (it
 * expired), or once the lab has submitted again since they were given, the
 * user is sent back to give them, so that a submission they have not seen
 * is not replaced.
 */
export const diagnosticTestsPostController = {
  async handler(request, h) {
    const refused = redirectWithoutAnimalHealthRegulations(request, h)

    if (refused) {
      return refused
    }

    const laboratoryDetails = getJourneyLaboratoryDetails(
      request,
      await getLabDiagnosticTestsRecord(request)
    )

    if (!laboratoryDetails) {
      return h.redirect(LABORATORY_DETAILS_PATH).code(statusCodes.seeOther)
    }

    const selections = parseDiagnosticTestsPayload(request.payload ?? {})
    const errors = validateDiagnosticTests(selections)

    if (errors.length > 0) {
      return renderDiagnosticTests(h, selections, errors)
    }

    const submission = buildDiagnosticTestsSubmission(
      request.auth.credentials?.user,
      selections,
      laboratoryDetails
    )

    await deliverDiagnosticTestsSubmission({
      request,
      submission,
      workbook: buildDiagnosticTestsWorkbook(selections)
    })
    await recordLabDiagnosticTests(request, {
      submission,
      selections,
      laboratoryDetails
    })

    clearJourneyLaboratoryDetails(request)
    request.yar.set(CONFIRMATION_SESSION_KEY, {
      referenceNumber: submission.referenceNumber
    })

    return h
      .redirect(DIAGNOSTIC_TESTS_CONFIRMATION_PATH)
      .code(statusCodes.seeOther)
  }
}

/**
 * Shown once the tests are submitted, like the report journeys'
 * confirmation: the reference to quote and what happens next. Without a
 * submission in this session there is nothing to confirm, so the user is
 * sent to the laboratory details page, as the report journeys send them to
 * their start.
 */
export const diagnosticTestsConfirmationGetController = {
  handler(request, h) {
    const refused = redirectWithoutAnimalHealthRegulations(request, h)

    if (refused) {
      return refused
    }

    const confirmation = request.yar.get(CONFIRMATION_SESSION_KEY)

    if (!confirmation?.referenceNumber) {
      return h.redirect(LABORATORY_DETAILS_PATH)
    }

    return h.view('diagnostic-tests/confirmation', {
      pageTitle: DIAGNOSTIC_TESTS_CONFIRMATION_TITLE,
      referenceNumber: confirmation.referenceNumber,
      reportingGuidance: REPORTING_GUIDANCE,
      submissionGuidance: SUBMISSION_GUIDANCE,
      submissionWelcomePath: POST_SIGN_IN_PATH
    })
  }
}
