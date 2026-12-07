import {
  RESUBMISSION_KEY,
  confirmedResubmissionOf,
  isConfirmedFor,
  replaceReportPath,
  reportDateStateOf,
  resubmissionOf,
  resubmitPath,
  withoutReportDate,
  withoutResubmission
} from './resubmission-state.js'

const AUGUST_2026 = { reportDate__month: 8, reportDate__year: 2026 }

describe('#resubmissionState', () => {
  test('Should name where a journey confirms replacing a report', () => {
    expect(replaceReportPath('bat-rabies')).toBe('/bat-rabies/replace-report')
  })

  test('Should name where a report is submitted again, its reference encoded', () => {
    expect(resubmitPath({ slug: 'bat-rabies' }, 'AB/12 3')).toBe(
      '/bat-rabies/resubmit/AB%2F12%203'
    )
  })

  test('Should read the marker only when it names a month', () => {
    expect(resubmissionOf({})).toBeNull()
    expect(resubmissionOf({ [RESUBMISSION_KEY]: 'yes' })).toBeNull()
    expect(resubmissionOf({ [RESUBMISSION_KEY]: { replaces: 'A' } })).toBeNull()
    expect(
      resubmissionOf({ [RESUBMISSION_KEY]: { reportMonth: '2026-08' } })
    ).toEqual({ reportMonth: '2026-08' })
  })

  test('Should hold a replacement confirmed only for the month it was confirmed for', () => {
    const marker = { [RESUBMISSION_KEY]: { reportMonth: '2026-08' } }

    expect(isConfirmedFor({ ...AUGUST_2026, ...marker })).toBe(true)
    expect(
      isConfirmedFor({ ...AUGUST_2026, reportDate__month: 9, ...marker })
    ).toBe(false)
    expect(isConfirmedFor(AUGUST_2026)).toBe(false)
    expect(isConfirmedFor(marker)).toBe(false)
  })

  test('Should only take a report as a resubmission for the month confirmed', () => {
    const marker = { reportMonth: '2026-08', replaces: 'REF-1' }

    expect(
      confirmedResubmissionOf({ ...AUGUST_2026, [RESUBMISSION_KEY]: marker })
    ).toBe(marker)
    expect(
      confirmedResubmissionOf({
        ...AUGUST_2026,
        reportDate__year: 2025,
        [RESUBMISSION_KEY]: marker
      })
    ).toBeNull()
    expect(confirmedResubmissionOf(AUGUST_2026)).toBeNull()
  })

  test('Should turn a month back into the report date as state holds it', () => {
    expect(reportDateStateOf('2026-08')).toEqual(AUGUST_2026)
  })

  test('Should drop the marker, and with the report date, the month entered', () => {
    const state = {
      ...AUGUST_2026,
      entries: [],
      [RESUBMISSION_KEY]: { reportMonth: '2026-08' }
    }

    expect(withoutResubmission(state)).toEqual({ ...AUGUST_2026, entries: [] })
    expect(withoutReportDate(state)).toEqual({ entries: [] })
    expect(state[RESUBMISSION_KEY]).toEqual({ reportMonth: '2026-08' })
  })
})
