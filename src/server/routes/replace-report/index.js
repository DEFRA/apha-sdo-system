import {
  replaceReportGetController,
  replaceReportPostController,
  resubmitGetController,
  resubmitPostController
} from './controller.js'

/**
 * Sets up the confirmation of replacing a report the lab has already
 * submitted for a month:
 *
 * - /{slug}/replace-report, where {slug} is a journey, upload or web form,
 *   reached from its report date page
 * - /{slug}/resubmit/{referenceNumber}, where {slug} is the report type's,
 *   reached from Resubmit on the previous submissions page
 *
 * The forms-engine serves the journeys at /{slug}/{path}; hapi prefers the
 * literal segments over that parameter, so these routes win for their own
 * paths. Because the routes carry the `slug` parameter,
 * restrictReportJourneys and the breadcrumbs treat them as part of the
 * report type's journey, and the engine's cache service finds the
 * journey's state by it.
 */
export const replaceReport = {
  plugin: {
    name: 'replace-report',
    register(server) {
      server.route([
        {
          method: 'GET',
          path: '/{slug}/replace-report',
          ...replaceReportGetController
        },
        {
          method: 'POST',
          path: '/{slug}/replace-report',
          ...replaceReportPostController
        },
        {
          method: 'GET',
          path: '/{slug}/resubmit/{referenceNumber}',
          ...resubmitGetController
        },
        {
          method: 'POST',
          path: '/{slug}/resubmit/{referenceNumber}',
          ...resubmitPostController
        }
      ])
    }
  }
}
