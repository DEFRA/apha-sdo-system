// Imported ahead of FormModel, which cannot be the first engine module a
// module loads. See no-future-dates-page-controller.js.
import '#/server/forms/controllers/no-future-dates-page-controller.js'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'

import { controllers } from '#/server/forms/controllers/index.js'
import { forms } from '#/server/forms/services/forms-service.js'

// 1 January 1996 for bat rabies, 1 January 2021 for reportable diseases.
// The field is a month and year, so the minimum is that January.
const MINIMUMS = [
  {
    slug: 'bat-rabies',
    earliest: { month: '1', year: '1996' },
    earlier: { month: '12', year: '1995' },
    text: 'Month covered must be the same as or after 1 January 1996'
  },
  {
    slug: 'animal-health-regulations',
    earliest: { month: '1', year: '2021' },
    earlier: { month: '12', year: '2020' },
    text: 'Month covered must be the same as or after 1 January 2021'
  },
  {
    slug: 'animal-health-regulations-web-form',
    earliest: { month: '1', year: '2021' },
    earlier: { month: '12', year: '2020' },
    text: 'Month covered must be the same as or after 1 January 2021'
  }
]

function reportDatePage(slug) {
  const form = forms.find(({ metadata }) => metadata.slug === slug)
  const model = new FormModel(
    form.definition,
    { basePath: slug },
    undefined,
    controllers
  )

  return model.pages.find((page) =>
    page.collection.fields.some((field) => field.name === 'reportDate')
  )
}

function errorsFor(page, { month, year }) {
  const { errors = [] } = page.collection.validate(
    { reportDate__month: month, reportDate__year: year },
    page.model.createTranslator()
  )

  return errors.map(({ href, text }) => ({ href, text }))
}

describe('Report date minimum', () => {
  test.each(MINIMUMS)(
    'Should accept $slug from $earliest.month/$earliest.year and refuse the month before',
    ({ slug, earliest, earlier, text }) => {
      const page = reportDatePage(slug)

      expect(errorsFor(page, earliest)).toEqual([])
      expect(errorsFor(page, earlier)).toEqual([
        { href: '#reportDate__month', text }
      ])
    }
  )
})
