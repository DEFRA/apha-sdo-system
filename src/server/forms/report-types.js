/**
 * The report types a signed-in user can submit. This is the single source of
 * truth: the Submission Welcome radios are built from it, and each entry is
 * turned into a form journey served at /{slug} by
 * src/server/forms/definitions/report-journey.js.
 *
 * The journeys are identical in structure, so an entry only carries what
 * differs: the URL slug, the copy, and the identifiers.
 *
 * `title` is the report type's one label, used for the form title and the
 * breadcrumb. Submission Welcome offers it quoted, after "Submit a" or
 * "Submit an".
 *
 * `welcomeHint`, when present, is the hint under that radio on Submission
 * Welcome.
 *
 * `reportDateGuidance` is the Markdown above the report date question: what
 * the month covered means for that report type and how often it is reported.
 *
 * `earliestReportMonth` is the minimum report date, as `YYYY-MM`. The forms
 * engine checks it as `earliestMonthYear` and refuses an earlier month.
 * Bat rabies (BR) starts at 1 January 1996. Reportable diseases monthly
 * reports (AHR) start at 1 January 2021.
 *
 * `kind` is the name shown as "Report type" on check your answers.
 *
 * `code` is the report type's identifier outside this service: it is the
 * suffix of the Entra app role that grants access to the journey
 * (Lab.<LAB>.<code>, see src/server/auth/report-access.js) and the
 * `processName` written to submission.json, so the two cannot drift.
 *
 * `webFormSlug`, when present, is a second journey for the same report type
 * in which the data is typed into a web form instead of uploaded as a file
 * (see src/server/forms/definitions/animal-health-regulations-web-form.js).
 * Such a report type gets a "How would you like to report" screen at
 * /{slug}/how-to-report before either journey starts. Both slugs resolve to
 * the report type in `reportTypesBySlug`, so access control, breadcrumbs and
 * the submission output treat the two journeys alike.
 *
 * IDs are hardcoded rather than generated so that form and page identifiers
 * stay stable across restarts and deployments.
 */
export const reportTypes = [
  {
    slug: 'bat-rabies',
    code: 'BR',
    title: 'Bat rabies report',
    kind: 'Bat rabies report',
    welcomeHint:
      'Use this service to submit your monthly bat rabies reports. The information you provide helps monitor and manage health threats and disease in bat populations across the UK and the British Isles.',
    earliestReportMonth: '1996-01',
    reportDateGuidance:
      'The month your report covers is the month in which your lab received the samples.\n' +
      '\n' +
      "You can only have one report for all the samples received during that month. This means that if you need to upload an amended report for that month, it will replace the one you've already uploaded.",
    ids: {
      form: 'b4c2d8e1-7f3a-4b96-9d05-8e6f1a2c3d40',
      reportDatePage: 'd06a6bbe-d570-4348-aec8-4b454bea9c1b',
      reportDateGuidance: '3a48b8fb-f9b7-434d-a75f-f95b94c78fee',
      reportDateField: 'bf2ebb57-b089-4103-9208-f68669dd7daf',
      filesUploadPage: '7bbc42ea-da26-410b-ad7a-ad3d0ff9e22f',
      filesUploadGuidance: 'ec8b0f37-44a9-4abe-9544-f61ffaa3d9bd',
      filesUploadField: '7cba6106-28d6-41fd-989f-fe81f009fcd1',
      summaryPage: '449a45f6-4541-4a46-91bd-8b8931b07b50'
    }
  },
  {
    slug: 'animal-health-regulations',
    webFormSlug: 'animal-health-regulations-web-form',
    code: 'AHR',
    title: 'Reportable diseases monthly report',
    kind: 'Reportable diseases monthly report',
    welcomeHint:
      'Submit monthly disease reports using this service. Your reports help monitor animal health and support the management of disease threats across Great Britain.',
    earliestReportMonth: '2021-01',
    reportDateGuidance:
      'The month your report covers is the month in which your lab tested the samples.\n' +
      '\n' +
      'You can only have one report for all the samples tested during that month.\n' +
      '\n' +
      "You must submit the report within the 30 days that follow the end of the month your report covers. You can add updates or amendments after this deadline, but you'll need to upload your whole report again.",
    ids: {
      form: '2f9a5c17-3b48-4e0d-9a61-c5d7e8f01234',
      reportDatePage: '5c1e7a92-8d34-4b6f-a0c8-1e2f3a4b5c6d',
      reportDateGuidance: 'b5f6b2b5-9dc9-4ff3-9ea7-677d82759eeb',
      reportDateField: 'a71b4d38-6e29-4c05-8f1a-9b0c1d2e3f40',
      filesUploadPage: '38e6c05a-1f47-4d92-b8e3-6a5f4c3b2a19',
      filesUploadGuidance: 'b8fdd1e3-dbc9-463a-9103-2b912952d451',
      filesUploadField: 'c02d9f65-4a83-4e17-9b52-7d8e9f0a1b2c',
      summaryPage: '9b4f2e81-7c56-4a3d-8e09-2f1a0b9c8d7e'
    }
  }
]

/**
 * The slugs a report type is served under: the upload journey and, when it
 * offers one, the web form journey.
 * @param {{ slug: string, webFormSlug?: string }} reportType - an entry of the registry
 * @returns {string[]}
 */
export function journeySlugsOf(reportType) {
  return [reportType.slug, reportType.webFormSlug].filter(Boolean)
}

/**
 * Where a report type asks how the user would like to report.
 * @param {{ slug: string }} reportType - an entry of the registry
 */
export function howToReportPath(reportType) {
  return `/${reportType.slug}/how-to-report`
}

// Every journey slug, upload or web form, resolves to its report type
export const reportTypesBySlug = new Map(
  reportTypes.flatMap((reportType) =>
    journeySlugsOf(reportType).map((slug) => [slug, reportType])
  )
)

export const reportTypesByCode = new Map(
  reportTypes.map((reportType) => [reportType.code, reportType])
)

/**
 * A lab's diagnostic tests declaration (see src/server/routes/diagnostic-tests)
 * as its submission history lists it. It is not a report type: it has no
 * forms-engine journey and is not offered on Submission Welcome. Its record
 * is delivered like a report's, with `slug` as its `form` and `code` as its
 * `processName`. `history` names its tab, heading and empty text on the
 * previous submissions page, which the report types derive from `title`.
 */
export const diagnosticTestsSubmissionType = {
  slug: 'diagnostic-tests',
  code: 'DT',
  title: 'Diagnostic tests',
  history: {
    heading: 'Diagnostic tests',
    emptyText: 'You have not submitted any diagnostic tests yet.'
  }
}

/**
 * Everything a lab submits that its submission history lists: the report
 * types, then the diagnostic tests.
 */
export const submissionTypes = [...reportTypes, diagnosticTestsSubmissionType]

export const submissionTypesByCode = new Map(
  submissionTypes.map((submissionType) => [submissionType.code, submissionType])
)
