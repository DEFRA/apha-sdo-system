// Import order matters here. The engine's page controllers form a cycle
// through its component barrel, so QuestionPageController.js throws unless a
// module that pulls the components in first has already been evaluated —
// report-entries.js, by way of the engine's component helpers.
import {
  ABORT_ENTRY_TEXT,
  ADDED_KEY,
  ENTRIES_KEY,
  SAVE_AND_EXIT_TEXT,
  answersSoFar,
  countConsistencyErrors,
  disallowedListAnswers,
  dropDisallowedAnswers,
  entriesOf,
  entriesPageOf,
  entryCaption,
  entryEvaluationState,
  entryHeading,
  entryHintValues,
  entryPagePath,
  entryPageHref,
  entryPagesOf,
  findEntry,
  firstIncompleteEntryPage,
  isAddedEntry,
  isEntryComplete,
  newEntryId,
  relevantEntryPages,
  removeEntry,
  upsertEntry
} from './report-entries.js'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import {
  evaluateTemplate,
  getCacheService
} from '@defra/forms-engine-plugin/engine/helpers.js'
import Boom from '@hapi/boom'
import Joi from 'joi'

import { POST_SIGN_IN_PATH } from '#/server/auth/auth-constants.js'
import { statusCodes } from '#/server/common/constants/status-codes.js'
import { PREVIOUS_SUBMISSIONS_PATH } from '#/server/routes/previous-submissions/controller.js'
import {
  RESUBMISSION_KEY,
  resubmissionOf
} from '../services/resubmission-state.js'

// A report submitted again whose entries could not be read back
export const ENTRIES_UNAVAILABLE_TEXT =
  'The entries of the report you are submitting again could not be loaded. Enter them again.'

// Rendered above the page heading rather than among the questions
const NOTIFICATION_BANNER = 'NotificationBanner'

// "Cancel this entry" posts the engine's delete action, the one its routes
// accept that means removing an item
const ABORT_ACTION = 'delete'

// The engine's translation key for a plain "Back" link
const BACK_TEXT_KEY = 'common.back'

/**
 * A page answered once per entry of an Animal Health Regulations web-form
 * report, served at /{slug}/{path}/{itemId} where itemId names the entry.
 *
 * The engine keeps a page's answers at the top level of form state and walks
 * the form's pages once to decide which are relevant. Here the answers are
 * kept in the entry instead (state.entries[], see report-entries.js), and
 * the engine's walk treats the whole run of entry pages as a single step
 * from the first of them to the report entries page. The walk of one entry's
 * own pages, conditions evaluated against that entry, is done here: it
 * decides which page comes next, which page the user may be on, and where a
 * back link goes.
 *
 * Above its question, each page lists the answers given so far, the report
 * date and the entry's earlier answers, each with a Change link back to its
 * page. Changing an earlier answer keeps the answers that followed it; only
 * an answer the change made impossible is dropped (a species the new
 * pathogen is not reported for, the other species once the species is on
 * the list), and the user is asked only what is then missing before being
 * returned to where the change came from.
 *
 * A report submitted again from the previous submissions page starts with
 * the entries of the report submitted (see src/server/routes/replace-report),
 * and its entries are gone through one after another, every page of each,
 * before the report entries page. The month is already answered, so Back
 * from the first entry returns to the previous submissions page.
 *
 * Beside Continue, "Save and exit" leaves for Submission Welcome without
 * saving the page being left (the pages before it are already saved), and
 * while an entry is being added, "Cancel this entry" discards it.
 *
 * The engine evaluates conditions, including those that decide which options
 * of a list are offered, against top-level state. Before it renders a page
 * the entry's answers are added to that state, so the species offered are
 * those for the entry's pathogen, and an answer that is not among the
 * options offered is refused.
 */
export class ReportEntryPageController extends QuestionPageController {
  /**
   * The page's field schema, kept for validating an entry (see
   * report-entries.js isEntryPageComplete). The collection's own state
   * schema is emptied because the engine validates it against top-level
   * state, where an entry's answers never are.
   */
  entryStateSchema

  constructor(model, pageDef) {
    super(model, pageDef)

    this.viewName = 'report-entry'
    this.entryStateSchema = this.collection.stateSchema
    this.collection.stateSchema = Joi.object()

    // The entry id travels with the form payload (see getFormParams)
    this.collection.formSchema = this.collection.formSchema.append({
      itemId: Joi.string().uuid().required()
    })
  }

  get keys() {
    return [ENTRIES_KEY]
  }

  get entryPages() {
    return entryPagesOf(this.model)
  }

  get isFirstEntryPage() {
    return this.entryPages[0] === this
  }

  get entriesPagePath() {
    return entriesPageOf(this.model)?.path ?? this.getSummaryPath()
  }

  /**
   * The entry the request is about, from state, or a new one with the
   * request's id when it has not been saved yet.
   * @param {object} request - the hapi request
   * @param {object} [state] - the form state
   */
  entryOf(request, state) {
    const itemId = this.getItemId(request)

    return findEntry(entriesOf(state), itemId) ?? { itemId }
  }

  getFormParams(request) {
    const params = super.getFormParams(request)

    // Apply the entry id in the URL to the form payload. A post without one
    // is refused by getStateFromValidForm rather than given an id here,
    // which would differ on every call.
    if (request?.payload && request.params.itemId) {
      params.itemId = request.params.itemId
    }

    return params
  }

  /**
   * The page's answers, read from the entry rather than top-level state
   */
  getFormDataFromState(request, state) {
    const params = this.getFormParams(request)
    const entry = findEntry(entriesOf(state), this.getItemId(request)) ?? {}

    return {
      ...params,
      ...this.collection.getFormDataFromState(entry)
    }
  }

  /**
   * Stores the page's answers in the entry, and the entry in the list. The
   * entry's other answers are kept, except those the new answers make
   * impossible: a list answer no longer among the options offered (a
   * species the new pathogen is not reported for) and the answers of pages
   * no longer relevant (the other species once the species is on the list).
   * This page's own answers are kept as given, for makePostRouteHandler to
   * refuse if they are not offered. An entry that is complete has been
   * added to the report, from now on it is edited.
   */
  getStateFromValidForm(request, state, payload) {
    const itemId = this.getItemId(request)

    if (!itemId) {
      throw Boom.badRequest('No entry id found')
    }

    const entries = entriesOf(state)
    const existing = findEntry(entries, itemId) ?? { itemId }
    const answers = this.collection.getStateFromValidForm(payload)

    const updated = dropDisallowedAnswers(
      this.model,
      { ...existing, ...answers, itemId },
      this
    )

    if (isEntryComplete(this.model, updated)) {
      updated[ADDED_KEY] = true
    }

    return { [ENTRIES_KEY]: upsertEntry(entries, updated) }
  }

  /**
   * For the engine's walk of the form the run of entry pages is one step:
   * from the first entry page straight to the report entries page.
   */
  getNextPath() {
    return this.entriesPagePath
  }

  /**
   * The page the user may be on. Until the report date is answered the
   * engine's own answer stands. Otherwise it is this page for the entry,
   * unless an earlier page of the entry is unanswered, or this page is not
   * relevant to the entry at all.
   */
  getRelevantPath(request, context) {
    const modelPath = super.getRelevantPath(request, context)
    const [firstPage] = this.entryPages

    if (!context.paths.includes(firstPage.path)) {
      return modelPath
    }

    const itemId = this.getItemId(request)

    if (!itemId) {
      return this.isFirstEntryPage ? this.path : this.entriesPagePath
    }

    const entry = this.entryOf(request, context.state)
    const pages = relevantEntryPages(this.model, entry)
    const incomplete = firstIncompleteEntryPage(this.model, entry)

    if (!pages.includes(this)) {
      return incomplete
        ? entryPagePath(incomplete, itemId)
        : this.entriesPagePath
    }

    const target =
      incomplete && pages.indexOf(incomplete) < pages.indexOf(this)
        ? incomplete
        : this

    return entryPagePath(target, itemId)
  }

  /**
   * Adds the entry's answers to the state the engine evaluates conditions
   * against, so conditional list options follow the entry's own answers
   * @param {object} request - the hapi request
   * @param {{ state: object, evaluationState: object }} context - the form context
   */
  evaluateForEntry(request, context) {
    Object.assign(
      context.evaluationState,
      entryEvaluationState(this.model, this.entryOf(request, context.state))
    )
  }

  makeGetRouteHandler() {
    const handler = super.makeGetRouteHandler()

    return (request, context, h) => {
      const itemId = this.getItemId(request)

      if (itemId) {
        this.evaluateForEntry(request, context)

        return handler(request, context, h)
      }

      // Start a new entry from the first entry page, unless there are
      // entries already, in which case the user chooses what to do next
      const nextPath =
        this.isFirstEntryPage && !entriesOf(context.state).length
          ? entryPagePath(this, newEntryId(), {
              returnUrl: request.query.returnUrl
            })
          : this.entriesPagePath

      return super.proceed(request, h, nextPath)
    }
  }

  /**
   * Handles "Cancel this entry", and refuses an answer that is not among the
   * options offered to the entry, or counts that contradict each other,
   * before the engine saves the page. A count the engine has already found
   * wrong is not compared with the others: its own error is enough.
   */
  makePostRouteHandler() {
    const handler = super.makePostRouteHandler()

    return (request, context, h) => {
      if (this.getFormParams(request).action === ABORT_ACTION) {
        return this.abortEntry(request, context, h)
      }

      this.evaluateForEntry(request, context)

      const entry = this.entryOf(request, context.state)
      const disallowed = disallowedListAnswers(this.model, this, entry)

      if (disallowed.length) {
        context.errors = [
          ...(context.errors ?? []),
          ...disallowed.map((field) => ({
            path: [field.name],
            href: `#${field.name}`,
            name: field.name,
            text: `Select one of the options shown for ${field.summaryLabel.toLowerCase()}`
          }))
        ]
      }

      const inconsistent = context.errors?.length
        ? []
        : countConsistencyErrors(this, entry)

      if (inconsistent.length) {
        context.errors = inconsistent
      }

      return handler(request, context, h)
    }
  }

  /**
   * After saving, on to the next page the entry needs answered, then to the
   * report entries page. A change link's returnUrl is honoured once the
   * entry has everything the page it returns to needs: changing the species
   * to "Other" still asks for the other species first, and a pathogen the
   * species is not reported for asks for the species again. Back to a later
   * page of this entry, only the pages before it have to be answered; back
   * to the report entries page or check your answers, all of them.
   */
  async proceed(request, h) {
    const state = await this.getState(request)
    const entry = this.entryOf(request, state)
    const { itemId } = entry
    const { returnUrl } = request.query
    const redirectTo = (href) => h.redirect(href).code(statusCodes.seeOther)

    if (returnUrl) {
      const incomplete = firstIncompleteEntryPage(
        this.model,
        entry,
        this.entryPageReturnedTo(returnUrl, itemId)
      )

      if (incomplete) {
        return redirectTo(entryPageHref(incomplete, itemId, { returnUrl }))
      }

      // The engine's proceed sends the user to the returnUrl
      return super.proceed(request, h, this.entriesPagePath)
    }

    // Not the engine's proceed, which would prefer a returnUrl
    const pages = relevantEntryPages(this.model, entry)
    const nextPage = pages[pages.indexOf(this) + 1]

    if (nextPage) {
      return redirectTo(entryPageHref(nextPage, itemId))
    }

    const marker = resubmissionOf(state)

    if (marker?.walkthrough) {
      return redirectTo(
        await this.nextInWalkthrough(request, state, marker, itemId)
      )
    }

    return redirectTo(this.getHref(this.entriesPagePath))
  }

  /**
   * Going through the entries of a report submitted again (see
   * src/server/routes/replace-report): from the last page of an entry, on to
   * the first page of the next one. After the last entry the walk is over,
   * and the report entries page follows.
   * @param {object} request - the hapi request
   * @param {object} state - the form state
   * @param {object} marker - the resubmission marker
   * @param {string} itemId - the id of the entry just answered
   * @returns {Promise<string>} where to go
   */
  async nextInWalkthrough(request, state, marker, itemId) {
    const entries = entriesOf(state)
    const index = entries.findIndex((entry) => entry.itemId === itemId)
    const nextEntry = index === -1 ? undefined : entries[index + 1]

    if (nextEntry) {
      return entryPageHref(this.entryPages[0], nextEntry.itemId)
    }

    await this.mergeState(request, state, {
      [RESUBMISSION_KEY]: { ...marker, walkthrough: false }
    })

    return this.getHref(this.entriesPagePath)
  }

  /**
   * The page of this entry a returnUrl goes back to, or undefined when it
   * goes elsewhere: the report entries page or check your answers.
   * @param {string} returnUrl - where the change came from
   * @param {string} itemId - the entry's id
   */
  entryPageReturnedTo(returnUrl, itemId) {
    return this.entryPages.find((page) =>
      returnUrl.includes(`${page.path}/${itemId}`)
    )
  }

  /**
   * Captions the page with the entry being added or edited, lists the
   * answers given so far above the question, lifts any notification banner
   * above the heading, and offers to save and exit or, while adding, to
   * abort the entry. The first entry page introduces the entry, so it is
   * headed with it ("Add entry 2") instead of captioned. Hints can name the
   * report month and the entry's answers.
   */
  getViewModel(request, context, translator) {
    const viewModel = super.getViewModel(request, context, translator)
    const entries = entriesOf(context.state)
    const entry = this.entryOf(request, context.state)
    const { components = [] } = viewModel

    // The engine styles every label of a page that asks several questions as
    // a medium heading (the counts page's three totals). The design has them
    // regular weight, like any other label text.
    const questions = components.filter(
      ({ isFormComponent }) => isFormComponent
    )

    if (questions.length > 1) {
      for (const { model } of questions) {
        if (model.label) {
          model.label.classes = ''
        }
      }
    }

    // The engine fills in Liquid templates in labels but not in hints, and
    // its templates read top-level state, where an entry's answers never
    // are. A hint here can name them ("tested in {{ month }} for
    // {{ pathogen }}", see entryHintValues). Liquid escapes what it fills
    // in, so the result is HTML.
    const hintContext = {
      ...context,
      relevantState: entryHintValues(
        this.model,
        entry,
        context.state,
        translator
      )
    }

    for (const { model } of questions) {
      if (model.hint?.text) {
        model.hint = { html: evaluateTemplate(model.hint.text, hintContext) }
      }
    }

    const heading = this.isFirstEntryPage
      ? {
          pageTitle: entryHeading(this.model, entries, entry),
          entryCaption: null
        }
      : { entryCaption: entryCaption(this.model, entries, entry) }

    return {
      ...viewModel,
      // The caption is rendered by the page, not as a section title
      sectionTitle: null,
      ...heading,
      banners: components.filter(isNotificationBanner),
      components: components.filter(
        (component) => !isNotificationBanner(component)
      ),
      answersSoFar: answersSoFar(
        this.model,
        this,
        entry,
        context.state,
        translator
      ),
      resubmissionNotice:
        resubmissionOf(context.state)?.entriesUnavailable && !entries.length
          ? ENTRIES_UNAVAILABLE_TEXT
          : null,
      saveAndExitText: SAVE_AND_EXIT_TEXT,
      abortText: ABORT_ENTRY_TEXT,
      // An entry added before is removed from the report entries page, with
      // confirmation, not aborted
      canAbort: !isAddedEntry(entry)
    }
  }

  /**
   * "Cancel this entry": drops the entry being added and sends the user on to
   * the report entries page when there are other entries. With none left the
   * report is abandoned, all of its state goes, the report date included, so
   * coming back starts afresh, and the user goes to Submission Welcome. An
   * entry added before is not dropped this way; the user is sent to confirm
   * removing it instead.
   */
  async abortEntry(request, context, h) {
    const entry = this.entryOf(request, context.state)
    const entries = entriesOf(context.state)
    const entriesPage = entriesPageOf(this.model)
    const redirectTo = (href) => h.redirect(href).code(statusCodes.seeOther)

    if (isAddedEntry(entry)) {
      return redirectTo(
        entriesPage
          ? entriesPage.getHref(`${entriesPage.path}/${entry.itemId}`)
          : this.getHref(this.getSummaryPath())
      )
    }

    const remaining = removeEntry(entries, entry.itemId)

    if (!remaining.length) {
      await getCacheService(request.server).clearState(request)

      return redirectTo(POST_SIGN_IN_PATH)
    }

    if (remaining.length !== entries.length) {
      await this.mergeState(request, context.state, {
        [ENTRIES_KEY]: remaining
      })
    }

    return redirectTo(this.getHref(this.entriesPagePath))
  }

  /**
   * "Save and exit": the engine has already saved everything but the page
   * being left, which is not saved. Back to Submission Welcome.
   */
  handleSaveAndExit(_request, _context, h) {
    return h.redirect(POST_SIGN_IN_PATH).code(statusCodes.seeOther)
  }

  /**
   * Back to the previous page the entry needed answered; from the first
   * page, to the report entries page when there are other entries, or else
   * to the page before the entries.
   */
  getBackLink(request, context, t) {
    const { returnUrl } = request.query

    if (returnUrl) {
      return {
        text: returnUrl.endsWith(this.getSummaryPath())
          ? t('pages.question.backToCheckAnswers')
          : t(BACK_TEXT_KEY),
        href: returnUrl
      }
    }

    const entry = this.entryOf(request, context.state)
    const pages = relevantEntryPages(this.model, entry)
    const previousPage = pages[pages.indexOf(this) - 1]

    if (previousPage) {
      return {
        text: t(BACK_TEXT_KEY),
        href: entryPageHref(previousPage, entry.itemId)
      }
    }

    if (resubmissionOf(context.state)?.walkthrough) {
      return {
        text: t(BACK_TEXT_KEY),
        href: this.walkthroughBackHref(entriesOf(context.state), entry)
      }
    }

    const others = entriesOf(context.state).filter(
      ({ itemId }) => itemId !== entry.itemId
    )
    const [firstPage] = this.entryPages
    const { paths } = context
    const pageBeforeEntries = paths[paths.indexOf(firstPage.path) - 1]
    const backPath = others.length ? this.entriesPagePath : pageBeforeEntries

    if (!backPath) {
      return undefined
    }

    return {
      text: t(BACK_TEXT_KEY),
      href: this.getHref(backPath)
    }
  }

  /**
   * Back from the first page of an entry while going through the entries of
   * a report submitted again: to the last page of the entry before, or from
   * the first entry to the previous submissions page the report was chosen
   * on. The month was not asked, so its page is not on the way back.
   * @param {object[]} entries - the entries in form state
   * @param {object} entry - the entry the page is for
   */
  walkthroughBackHref(entries, entry) {
    const index = entries.findIndex(({ itemId }) => itemId === entry.itemId)
    const previousEntry = index > 0 ? entries[index - 1] : undefined

    if (!previousEntry) {
      return PREVIOUS_SUBMISSIONS_PATH
    }

    const lastPage = relevantEntryPages(this.model, previousEntry).at(-1)

    return entryPageHref(lastPage, previousEntry.itemId)
  }
}

function isNotificationBanner(component) {
  return component.type === NOTIFICATION_BANNER
}
