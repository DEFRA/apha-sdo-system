/**
 * A report must be uploaded under a file name that includes the report date
 * the user entered, so a report for 03/2025 has to include 2025-03. Extra
 * text after that token is allowed (2025-03 BR Report.xls,
 * 2025-03-BR-Report.xls), as is any casing or file extension. A different
 * order, a missing hyphen or an unpadded month is not: 03-2025, 202503 and
 * 2025-3 all fail.
 *
 * The rule is applied wherever an uploaded file meets a report date — on
 * upload, when the report date changes, and again at submit — so it lives here
 * rather than in any one controller.
 */

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]

// Every report journey names its MonthYearField this (see report-journey.js)
const REPORT_DATE_FIELD_NAME = 'reportDate'

/**
 * The report date as entered, recovered from form state. A MonthYearField
 * holds its two inputs flat in state (reportDate__month and reportDate__year);
 * the combined { month, year } object never exists there, so reading
 * state.reportDate finds nothing.
 * @param {object} [state] - the form state
 */
export function reportDateFromState(state) {
  return {
    month: state?.[`${REPORT_DATE_FIELD_NAME}__month`],
    year: state?.[`${REPORT_DATE_FIELD_NAME}__year`]
  }
}

/**
 * The month name and year of a report date, or undefined when the date is
 * missing or unusable.
 * @param {{ month?: number|string, year?: number|string }} [reportDate] - the MonthYearField value from form state
 */
function reportDateParts(reportDate) {
  const month = Number(reportDate?.month)
  const year = Number(reportDate?.year)

  if (!Number.isInteger(month) || month < 1 || month > MONTH_NAMES.length) {
    return undefined
  }

  if (!Number.isInteger(year)) {
    return undefined
  }

  return { monthName: MONTH_NAMES[month - 1], month, year }
}

/**
 * The year-month token a report file name must include, or undefined when the
 * date is missing or unusable. March 2025 is 2025-03. Callers treat undefined
 * as "nothing to validate against", which is what happens on preview URL
 * direct access or if the report date page has not been answered yet.
 * @param {{ month?: number|string, year?: number|string }} [reportDate] - the MonthYearField value from form state
 */
export function expectedReportFileName(reportDate) {
  const parts = reportDateParts(reportDate)

  return parts && `${parts.year}-${String(parts.month).padStart(2, '0')}`
}

/**
 * The report date as the engine displays it on check your answers, e.g.
 * "March 2024". Used for submission.json when the answer itself is not to
 * hand.
 * @param {{ month?: number|string, year?: number|string }} [reportDate] - the MonthYearField value from form state
 */
export function reportMonthYearLabel(reportDate) {
  const parts = reportDateParts(reportDate)

  return parts && `${parts.monthName} ${parts.year}`
}

/**
 * The report date a label such as "March 2024" names, the reverse of
 * reportMonthYearLabel, or undefined when it names none. The submission
 * history holds a report's month this way.
 * @param {string | null} [label] - a month name and year
 * @returns {{ month: number, year: number } | undefined}
 */
export function reportDateFromLabel(label) {
  const [monthName, year, ...rest] = String(label ?? '')
    .trim()
    .split(/\s+/)
  const month =
    MONTH_NAMES.findIndex(
      (name) => name.toLowerCase() === monthName?.toLowerCase()
    ) + 1

  if (!month || rest.length || !/^\d{4}$/.test(year ?? '')) {
    return undefined
  }

  return { month, year: Number(year) }
}

/**
 * The month of a report date by its English name, e.g. "March", or undefined
 * when the date is missing or unusable. APHA's report workbook holds the
 * month this way (see
 * src/server/forms/services/animal-health-regulations-workbook.js).
 * @param {{ month?: number|string, year?: number|string }} [reportDate] - the MonthYearField value from form state
 */
export function reportMonthName(reportDate) {
  return reportDateParts(reportDate)?.monthName
}

/**
 * @param {string} [filename] - the uploaded file name, with or without extension
 * @param {{ month?: number|string, year?: number|string }} [reportDate] - the MonthYearField value from form state
 */
export function matchesReportFileName(filename, reportDate) {
  const expected = expectedReportFileName(reportDate)

  if (!expected) {
    return true
  }

  return String(filename ?? '')
    .toLowerCase()
    .includes(expected.toLowerCase())
}

/**
 * The file name held in a forms-engine FileState entry.
 * @param {{ status?: { form?: { file?: { filename?: string } } } }} [fileState] - an entry of a FileUploadField value
 */
export function uploadedFileName(fileState) {
  return fileState?.status?.form?.file?.filename
}

/**
 * Splits uploaded files into those whose name includes the report date and
 * those that do not.
 * @param {object[]} [files] - a FileUploadField value from form state
 * @param {{ month?: number|string, year?: number|string }} [reportDate] - the MonthYearField value from form state
 */
export function partitionFilesByName(files, reportDate) {
  const kept = []
  const rejected = []

  for (const file of files ?? []) {
    if (matchesReportFileName(uploadedFileName(file), reportDate)) {
      kept.push(file)
    } else {
      rejected.push(file)
    }
  }

  return { kept, rejected }
}

/**
 * Error message shown for a rejected file, worded to match the file upload
 * errors the forms engine raises itself ("The selected file must be smaller
 * than 100MB"). Names the file whenever we know it, so the user can see
 * which name fell short of the rule.
 * @param {string} [filename] - the rejected file name
 * @param {string} expected - the year-month token the report date requires
 */
export function reportFileNameErrorText(filename, expected) {
  const subject = String(filename ?? '').trim()

  return subject
    ? `‘${subject}’ must include ‘${expected}’`
    : `The selected file must include ‘${expected}’`
}
