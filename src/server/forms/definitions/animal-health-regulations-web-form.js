/**
 * Animal Health Regulations report entered as a web form.
 *
 * The second way of submitting an AHR report: instead of uploading a data
 * file (see report-journey.js), the user answers the questions below and the
 * answers themselves are the report. Reached from the "How would you like to
 * report" screen and served at /{webFormSlug} by the forms-engine-plugin.
 *
 * The pages, lists and conditions were designed in the Defra Forms Designer
 * (form "sdo-web-report") and are reproduced here with their identifiers, so
 * the journey can be compared with the design. The generated field and list
 * names were replaced with readable ones; the conditions refer to components
 * and list items by id, so they are unaffected. The report date field is
 * named `reportDate` because the output service reads that answer to fill
 * `reportMonthYear` in submission.json, the same as the upload journey.
 *
 * The lists and conditions are in animal-health-regulations-web-form-lists.js.
 *
 * Where this file goes beyond the design, it says so at the place: the
 * "Important" notification banner, the counts being whole non-negative
 * numbers, and the report entries page. The lists module does the same for
 * the species offered per pathogen.
 *
 * A report can carry several entries (one per pathogen, species and nation),
 * so the five pages from pathogen to counts are answered once per entry. The
 * engine only repeats single pages, so those pages belong to the `entries`
 * section and are served by ReportEntryPageController, which keeps each
 * entry's answers under `state.entries[]` (see
 * src/server/forms/controllers/report-entries.js). The report entries page
 * that follows them is not in the design: it lists the entries added so far
 * and offers "Add another entry to the report".
 *
 * Engine V2: the first page is the start page, pages follow in array order,
 * and a page with a `condition` is skipped unless the condition holds.
 */

import { reportTypesBySlug } from '../report-types.js'
import {
  COUNTRIES_LIST_ID,
  PATHOGEN_FIELD_ID,
  PATHOGENS_LIST_ID,
  SPECIES_FIELD_ID,
  SPECIES_IS_OTHER_CONDITION_ID,
  SPECIES_LIST_ID,
  conditions,
  lists
} from './animal-health-regulations-web-form-lists.js'
import { REPORT_SUBMISSION_GUIDANCE } from './report-journey.js'

const reportType = reportTypesBySlug.get('animal-health-regulations')

const now = new Date()
const user = { id: 'system', displayName: 'System' }

const author = {
  createdAt: now,
  createdBy: user,
  updatedAt: now,
  updatedBy: user
}

// The pages answered once per entry. The section title, numbered, is the
// caption of each of them ("Entry 1"), and names an entry on the report
// entries page and on check your answers.
const ENTRIES_SECTION_ID = 'e4a1c6d2-5b7f-4e38-9a0c-2d6f8b1e3c57'
const ENTRY_PAGE_CONTROLLER = 'ReportEntryPageController'

const NUMBER_FIELD_OPTIONS = {
  required: true,
  classes: 'govuk-input--width-4',
  prefix: '',
  suffix: ''
}

// The counts are whole numbers of submissions and samples, never negative.
// The design leaves this open; precision 0 makes the engine require an
// integer. The counts must also agree with each other: no more submissions
// with a positive sample than submissions tested, and at least as many
// positive samples as submissions with one. That is checked by
// ReportEntryPageController (see report-entries.js countConsistencyErrors).
const COUNT_SCHEMA = { min: 0, precision: 0 }

export const metadata = {
  id: '17b14d64-0388-4057-b7d2-629169037f05',
  slug: reportType.webFormSlug,
  title: reportType.title,
  organisation: 'Defra',
  teamName: 'APHA SDO',
  teamEmail: 'sdo@apha.gov.uk',
  submissionGuidance: REPORT_SUBMISSION_GUIDANCE,
  notificationEmail: 'sdo@apha.gov.uk',
  ...author,
  live: author
}

export const definition = {
  engine: 'V2',
  schema: 2,
  name: reportType.title,
  startPage: '/what-month-does-your-report-cover',
  sections: [
    {
      id: ENTRIES_SECTION_ID,
      name: 'entries',
      title: 'Entry'
    }
  ],
  pages: [
    {
      id: '25512f3f-899f-44fe-87a9-621eceee7d67',
      path: '/what-month-does-your-report-cover',
      title: 'What month does your report cover?',
      // Same back link as the upload journeys' reporting period page
      controller: 'ReportDatePageController',
      components: [
        {
          id: '686b276a-fdd5-4c35-8d2e-01755b5f0f83',
          type: 'Markdown',
          content:
            'The month your report covers is the month in which your lab tested the samples.\n' +
            '\n' +
            'You can only have one report for all the samples tested during that month.\n' +
            '\n' +
            "You must submit the report within the 30 days that follow the end of the month your report covers. You can add updates or amendments after this deadline, but you'll need to submit your whole report again.",
          options: {},
          schema: {}
        },
        {
          id: 'c3f80afa-be88-4aad-af06-b762c8a4d72b',
          type: 'MonthYearField',
          name: 'reportDate',
          title: 'Month covered',
          shortDescription: 'Month your report covers',
          hint: 'For example, 08 2026',
          options: {
            required: true,
            // Same minimum as the upload journey: 1 January 2021
            earliestMonthYear: reportType.earliestReportMonth
          },
          schema: {}
        }
      ]
    },
    {
      id: 'cf6d478e-37f4-45d3-a534-1be5662f7dd0',
      path: '/which-pathogen-was-tested',
      // Not shown: the first entry page is headed with the entry, "Add
      // entry 1" or "Edit entry 1" (see ReportEntryPageController)
      title: 'Which pathogen was tested?',
      section: ENTRIES_SECTION_ID,
      controller: ENTRY_PAGE_CONTROLLER,
      components: [
        {
          // Designed as Markdown headed "Important"; shown as a GOV.UK
          // notification banner above the page heading instead
          id: 'b99a0dee-ff66-4b9a-be20-582b1f8aa204',
          type: 'NotificationBanner',
          title: 'Important',
          content:
            'Do not include PRRSV-2 or BVDV-2 in this report if they have been differentiated from PRRSV-1 or BVDV-1.\n' +
            'Report them separately using the [immediate reporting protocol](https://www.gov.uk/example){:target="_blank"}',
          options: {},
          schema: {}
        },
        {
          id: '0dea7cb0-fffc-47b0-a2b3-bd3c9cc1f0cf',
          type: 'Markdown',
          content:
            'Each entry is made up of the test results for:\n' +
            '\n' +
            '- one pathogen\n' +
            '- one species (any number of individual animals)\n' +
            '- either England, Scotland, Wales or ‘Unknown’\n' +
            '\n' +
            'If you do not know which nation the samples came from you can create an entry for ‘Unknown’ for those test results.',
          options: {},
          schema: {}
        },
        {
          id: PATHOGEN_FIELD_ID,
          type: 'SelectField',
          name: 'pathogen',
          title: 'Select the pathogen that was tested',
          shortDescription: 'Selected pathogen',
          hint: '',
          list: PATHOGENS_LIST_ID,
          options: {
            required: true
          },
          schema: {}
        }
      ]
    },
    {
      id: '0111e9e9-36d5-4d53-afbf-e8f954fd736a',
      path: '/which-species-was-tested',
      title: 'Which species was tested?',
      section: ENTRIES_SECTION_ID,
      controller: ENTRY_PAGE_CONTROLLER,
      components: [
        {
          id: 'a16fd9e2-9178-41ce-ad63-4d3043fcc666',
          type: 'Markdown',
          content:
            'A submission may contain samples from multiple individual animals from the same premises as part of the investigation.',
          options: {},
          schema: {}
        },
        {
          // Designed as an autocomplete; a select shows every species offered
          id: SPECIES_FIELD_ID,
          type: 'SelectField',
          name: 'species',
          title: 'What species is the report for?',
          shortDescription: 'Species',
          errorDescription: 'a species',
          hint: 'Select the species. If the species is not listed by its family name or the species name, select ‘Other’.',
          list: SPECIES_LIST_ID,
          options: {
            required: true
          },
          schema: {}
        }
      ]
    },
    {
      id: 'a5d6bb63-ed7d-4dde-81a9-1d06ac125608',
      path: '/enter-other-species',
      title: 'Enter species name',
      section: ENTRIES_SECTION_ID,
      controller: ENTRY_PAGE_CONTROLLER,
      condition: SPECIES_IS_OTHER_CONDITION_ID,
      components: [
        {
          // The only question on the page, so its label is the page heading
          id: 'db751722-9009-4940-be55-f13eb3524444',
          type: 'TextField',
          name: 'otherSpecies',
          title: 'Species name',
          shortDescription: 'Other species',
          errorDescription: 'Name of species',
          hint: 'Enter the name of the species the report is for.',
          options: {
            required: true,
            classes: ''
          },
          schema: {}
        }
      ]
    },
    {
      id: '65f121f0-c164-4d7c-ac5f-fadd1308c219',
      path: '/which-country-were-the-samples-collected-in',
      title: 'Which nation were the samples collected in?',
      section: ENTRIES_SECTION_ID,
      controller: ENTRY_PAGE_CONTROLLER,
      components: [
        {
          id: '34b90c01-403a-4456-ba65-aec254f9ee1e',
          type: 'Markdown',
          content:
            "Select where the samples were collected. Choose England, Scotland, Wales or Unknown (if you don't know where the samples were collected)",
          options: {},
          schema: {}
        },
        {
          id: 'e2b41ec2-71d2-455a-bf50-a65fa478bada',
          type: 'SelectField',
          name: 'country',
          title: 'Nation',
          shortDescription: 'Nation',
          errorDescription: 'a nation',
          hint: 'Select where the samples were collected.',
          list: COUNTRIES_LIST_ID,
          options: {
            required: true
          },
          schema: {}
        }
      ]
    },
    {
      id: 'f2925d3e-3d7a-43e5-9876-fad2177f3cf0',
      path: '/number-of-submissions-of-diagnostic-tests',
      title: 'Number of submissions of diagnostic tests',
      section: ENTRIES_SECTION_ID,
      controller: ENTRY_PAGE_CONTROLLER,
      components: [
        {
          id: '925f35f5-e94f-46ca-952d-0edc7d5868a0',
          type: 'Markdown',
          content:
            'A submission may contain samples from multiple individual animals from the same premises as part of the investigation.\n' +
            '\n' +
            '# Enter number of submissions',
          options: {},
          schema: {}
        },
        {
          id: '54acf930-ea5e-40d1-bed5-1e50ce6cf676',
          type: 'NumberField',
          name: 'submissionsWithQualifyingTest',
          // Designed as "(optional)", but required like the other counts
          title: 'Total submissions',
          shortDescription: 'Submissions with at least one qualifying test',
          // The month and the entry's answers are filled in by
          // ReportEntryPageController
          hint: 'Total number of submissions tested in {{ month }} for {{ pathogen }} for {{ species }} in {{ nation }} with at least one qualifying test',
          options: NUMBER_FIELD_OPTIONS,
          schema: COUNT_SCHEMA
        },
        {
          id: '3df02d89-99a3-44ed-a9fe-f029fe7268b3',
          type: 'NumberField',
          name: 'submissionsWithPositiveSamples',
          title: 'Total positive submissions',
          shortDescription: 'Submissions with at least one positive result',
          hint: 'Total number of submissions tested in {{ month }} for {{ pathogen }} for {{ species }} in {{ nation }} that contained one or more positive samples',
          options: NUMBER_FIELD_OPTIONS,
          schema: COUNT_SCHEMA
        },
        {
          id: 'e7b8d99b-8572-438b-a6bc-514577d0a1d7',
          type: 'NumberField',
          name: 'positiveSamples',
          title: 'Total positive samples',
          shortDescription: 'Total positive samples',
          hint: 'Total number of positive samples identified in {{ month }} for {{ pathogen }} for {{ species }} in {{ nation }}',
          options: NUMBER_FIELD_OPTIONS,
          schema: COUNT_SCHEMA
        }
      ]
    },
    {
      // Not in the design: lists the entries added so far, with "Add another
      // entry to the report" and "Continue" (see ReportEntriesPageController)
      id: '3c9d7e5f-1a2b-4c8d-9e0f-6b5a4d3c2e1f',
      path: '/report-entries',
      title: 'Report entries',
      controller: 'ReportEntriesPageController',
      components: []
    },
    {
      id: 'd6d1f2f3-3b76-457c-ab65-204c6ff85e50',
      path: '/summary',
      title: 'Check your answers before submitting',
      controller: 'SummaryPageWithConfirmationEmailController'
    }
  ],
  conditions,
  lists,
  options: {
    showReferenceNumber: true,
    disableUserFeedback: true
  }
}
