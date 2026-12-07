/**
 * The entries of a web form report the lab has already submitted, read back
 * so that submitting the report again starts from them (see
 * src/server/routes/replace-report).
 *
 * The service keeps no copy of a submitted report: its entries are read from
 * the submission.json it delivered to the landing zone of the Azure
 * container (see output-service.js), {folder}/{referenceNumber}/submission.json.
 * There each entry holds its answers as given, by answer name, the counts as
 * text. Each is turned back into an entry of form state by validating it
 * against the entry pages as if the user had typed it in, so an answer the
 * form no longer accepts is left out and asked for again.
 */

// Import order matters here. The engine's modules form a cycle through its
// component barrel, so report-entries.js, which pulls the components in
// first, has to be evaluated before the engine's models.
import {
  ADDED_KEY,
  MAX_ENTRIES,
  dropDisallowedAnswers,
  entryPagesOf,
  isEntryComplete,
  newEntryId
} from '../controllers/report-entries.js'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { validationOptions } from '@defra/forms-engine-plugin/engine/pageControllers/validationOptions.js'

import { config } from '#/config/config.js'
import {
  azureStorageService,
  submissionsFolderPrefix
} from '#/server/upload/services/azure-storage-service.js'
import { controllers } from '../controllers/index.js'
import {
  definition,
  metadata
} from '../definitions/animal-health-regulations-web-form.js'
import { submissionIdentity } from './submission-identity.js'

const SUBMISSION_FILE_NAME = 'submission.json'

let webFormModel

/**
 * The web form as the engine serves it, built once, for its entry pages,
 * conditions and lists
 */
function webFormModelOf() {
  webFormModel ??= new FormModel(
    definition,
    { basePath: metadata.slug },
    undefined,
    controllers
  )

  return webFormModel
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Where a submission's record is in the Azure container
 * @param {string} referenceNumber
 */
export function submissionJsonBlobName(referenceNumber) {
  return `${submissionsFolderPrefix()}${referenceNumber}/${SUBMISSION_FILE_NAME}`
}

/**
 * The submission.json of a submission, or null when there is none to read
 * @param {string} referenceNumber
 */
async function readSubmissionJson(referenceNumber) {
  const download = await azureStorageService.downloadFile(
    referenceNumber,
    submissionJsonBlobName(referenceNumber)
  )

  if (!download.success) {
    return null
  }

  const content = await azureStorageService.streamToBuffer(download.stream)
  const record = JSON.parse(content.toString('utf8'))

  return isRecord(record) ? record : null
}

/**
 * A submitted entry back as an entry of form state, under a new id. Each
 * entry page's answers are kept when they would be accepted if typed in
 * again; an entry with every page answered is added to the report, one
 * with a page left to answer is completed on the way through.
 * @param {object} model - the web form model
 * @param {object} answers - the entry as submission.json holds it
 */
export function entryStateOf(model, answers) {
  const itemId = newEntryId()
  let entry = { itemId }

  for (const page of entryPagesOf(model)) {
    const payload = { itemId }

    for (const field of page.collection.fields) {
      if (answers[field.name] !== undefined && answers[field.name] !== null) {
        payload[field.name] = answers[field.name]
      }
    }

    const { error, value } = page.collection.formSchema.validate(payload, {
      ...validationOptions,
      stripUnknown: true
    })

    if (!error) {
      entry = { ...entry, ...page.collection.getStateFromValidForm(value) }
    }
  }

  entry = dropDisallowedAnswers(model, entry)

  if (isEntryComplete(model, entry)) {
    entry[ADDED_KEY] = true
  }

  return entry
}

/**
 * The entries of the web form report the signed-in user's lab submitted
 * under the reference, as entries of form state, or null when they cannot
 * be read: Azure is off, the record is not there, or it is not the lab's
 * web form report of the type. Why is logged.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ code: string, webFormSlug?: string }} reportType - an entry of the report type registry
 * @param {string} referenceNumber
 * @returns {Promise<object[] | null>}
 */
export async function loadPreviousWebFormEntries(
  request,
  reportType,
  referenceNumber
) {
  if (!config.get('azure.storage.enabled')) {
    return null
  }

  let record

  try {
    record = await readSubmissionJson(referenceNumber)
  } catch (error) {
    request.logger?.warn?.(
      { err: error, referenceNumber },
      'Submitted web form report could not be read'
    )

    return null
  }

  const lab = submissionIdentity(request.auth?.credentials?.user).organisationId

  if (
    !record ||
    !lab ||
    record.organisationId !== lab ||
    record.processName !== reportType.code ||
    record.form !== reportType.webFormSlug
  ) {
    request.logger?.warn?.(
      { referenceNumber, found: Boolean(record) },
      'Submitted web form report not found for the lab'
    )

    return null
  }

  const model = webFormModelOf()

  return (Array.isArray(record.entries) ? record.entries : [])
    .filter(isRecord)
    .slice(0, MAX_ENTRIES)
    .map((answers) => entryStateOf(model, answers))
}
