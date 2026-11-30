import { Effect, Option, Schema, Stream } from 'effect'
import { AsyncData, Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back, pushUrl } from 'foldkit/navigation'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { UpdateAccountRequest } from '../../../shared/api'
import { Account } from '../../../shared/entities'
import { formatCurrency, getProgress } from '../../../shared/format'
import * as Form from '../../account-form'
import * as Api from '../../api'
import * as Live from '../../live'
import { depositRouter, homeRouter, transactionsRouter, transferRouter, withdrawRouter } from '../../route'
import * as Ui from '../../ui'

import './account-detail.css'

/**
 * Account (`/accounts/:accountId`), ported from RN `app/[id].tsx`: balance and
 * goal progress, quick actions (deposit, withdraw, transfer, transactions),
 * inline edit of name / goal with a ✓ that appears once something changed,
 * archive / restore, and delete behind an action sheet.
 *
 * Unsaved changes (RN `useUnsavedChangesWarning`): Back and the quick actions
 * ask "Discard changes?" while the form is dirty, and reloading or closing the
 * tab asks the browser's own question.
 *
 * A missing account shows a not-found state; an archived one is read-only
 * with a Restore action (the server rejects money moves on it).
 *
 * Live updates re-fetch the account when another tab or device writes. While
 * the form has unsaved edits only the read-only parts (balance, progress,
 * archived state) refresh; the person's edits are kept.
 */

// MODEL

export const DetailData = Schema.Struct({
  account: Account,
  activeAccountCount: Schema.Int,
})
export type DetailData = typeof DetailData.Type

export const FetchError = Schema.Struct({
  isNotFound: Schema.Boolean,
  message: Schema.String,
})
export type FetchError = typeof FetchError.Type

export const DetailAsyncData = AsyncData.Schema(DetailData, FetchError)

/** Where the person was going when the discard prompt opened. */
export const Leave = defineTaggedUnion({
  Back: {},
  ToHref: { href: Schema.String },
})
export type Leave = typeof Leave.Type

export const Dialog_ = defineTaggedUnion({
  DiscardChanges: { leave: Leave },
  ConfirmArchive: {},
  ConfirmRestore: {},
  ConfirmDelete: {},
})
export type Dialog_ = typeof Dialog_.Type

export const Model = Schema.Struct({
  accountId: Schema.String,
  data: DetailAsyncData.schema,
  form: Form.AccountForm,
  hasAttemptedSave: Schema.Boolean,
  isSaving: Schema.Boolean,
  maybeServerError: Schema.Option(Form.ServerError),
  maybeDialog: Schema.Option(Dialog_),
  isMutating: Schema.Boolean,
  maybeActionError: Schema.Option(Schema.String),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchAccount: { accountId: Schema.String, data: DetailData },
  FailedFetchAccount: { accountId: Schema.String, error: FetchError },
  ReceivedLiveChange: {},
  ClickedRetry: {},
  ChangedName: { value: Schema.String },
  ChangedTargetAmount: { value: Schema.String },
  ToggledGoal: {},
  SubmittedForm: {},
  SucceededSave: { account: Account },
  FailedSave: { error: Form.ServerError },
  ClickedBack: {},
  ClickedLeaveTo: { href: Schema.String },
  ClickedKeepEditing: {},
  ClickedDiscard: {},
  ClickedArchive: {},
  ConfirmedArchive: {},
  ClickedRestore: {},
  ConfirmedRestore: {},
  SucceededRestore: { account: Account },
  ClickedDelete: {},
  ConfirmedDelete: {},
  SucceededLeavingMutation: {},
  FailedMutation: { error: Schema.String },
  DismissedDialog: {},
  CompletedNavigate: {},
  CompletedFocus: {},
})
export type Message = typeof Message.Type

// COMMAND

export const FetchAccount = Command.define('FetchAccount', {
  args: { accountId: Schema.String },
  messages: [Message.SucceededFetchAccount, Message.FailedFetchAccount],
  execute: ({ accountId }) =>
    Effect.all([Api.getAccount(accountId), Api.getSummary], { concurrency: 'unbounded' }).pipe(
      Effect.map(([account, summary]) =>
        Message.SucceededFetchAccount({ accountId, data: { account, activeAccountCount: summary.activeAccountCount } }),
      ),
      Effect.catch((error) =>
        Effect.succeed(
          Message.FailedFetchAccount({
            accountId,
            error: { isNotFound: error.code === 'NotFound', message: error.message },
          }),
        ),
      ),
      Effect.provide(Api.layer),
    ),
})

export const SaveAccount = Command.define('SaveAccount', {
  args: { accountId: Schema.String, input: UpdateAccountRequest },
  messages: [Message.SucceededSave, Message.FailedSave],
  execute: ({ accountId, input }) =>
    Api.updateAccount(accountId, input).pipe(
      Effect.map((account) => Message.SucceededSave({ account })),
      Effect.catch((error) => Effect.succeed(Message.FailedSave({ error: Form.serverErrorFrom(error) }))),
      Effect.provide(Api.layer),
    ),
})

/** Archive, then leave the page like RN (`router.back()`). */
export const ArchiveAccount = Command.define('ArchiveAccount', {
  args: { accountId: Schema.String },
  messages: [Message.SucceededLeavingMutation, Message.FailedMutation],
  execute: ({ accountId }) =>
    Api.archiveAccount(accountId).pipe(
      Effect.as(Message.SucceededLeavingMutation()),
      Effect.catch((error) => Effect.succeed(Message.FailedMutation({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const RestoreAccount = Command.define('RestoreAccount', {
  args: { accountId: Schema.String },
  messages: [Message.SucceededRestore, Message.FailedMutation],
  execute: ({ accountId }) =>
    Api.unarchiveAccount(accountId).pipe(
      Effect.map((account) => Message.SucceededRestore({ account })),
      Effect.catch((error) => Effect.succeed(Message.FailedMutation({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const DeleteAccount = Command.define('DeleteAccount', {
  args: { accountId: Schema.String },
  messages: [Message.SucceededLeavingMutation, Message.FailedMutation],
  execute: ({ accountId }) =>
    Api.deleteAccount(accountId).pipe(
      Effect.as(Message.SucceededLeavingMutation()),
      Effect.catch((error) => Effect.succeed(Message.FailedMutation({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigate],
  execute: back().pipe(Effect.as(Message.CompletedNavigate())),
})

export const NavigateTo = Command.define('NavigateTo', {
  args: { href: Schema.String },
  messages: [Message.CompletedNavigate],
  execute: ({ href }) => pushUrl(href).pipe(Effect.as(Message.CompletedNavigate())),
})

export const FocusDialog = Command.define('FocusDialog', {
  messages: [Message.CompletedFocus],
  execute: Ui.focusDialog.pipe(Effect.as(Message.CompletedFocus())),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

export const initialModel = (accountId: string): Model => ({
  accountId,
  data: DetailAsyncData.Loading(),
  form: Form.initialAccountForm,
  hasAttemptedSave: false,
  isSaving: false,
  maybeServerError: Option.none(),
  maybeDialog: Option.none(),
  isMutating: false,
  maybeActionError: Option.none(),
})

/** Called by the root every time this route is entered. */
export const init = (params: { accountId: string }): UpdateReturn => ({
  model: initialModel(params.accountId),
  commands: [FetchAccount({ accountId: params.accountId })],
})

// HELPERS

export const maybeAccount = (model: Model): Option.Option<Account> =>
  Option.map(AsyncData.getData(model.data), (data) => data.account)

export const isArchived = (account: Account): boolean => Option.isSome(account.archivedAt)

/** True while the form differs from the saved account. */
export const isDirty = (model: Model): boolean =>
  Option.match(maybeAccount(model), {
    onNone: () => false,
    onSome: (account) => !isArchived(account) && Form.isEditFormDirty(model.form, account),
  })

const leaveCommand = (leave: Leave) =>
  Leave.match(leave, {
    Back: () => NavigateBack(),
    ToHref: ({ href }) => NavigateTo({ href }),
  })

const openDialog = (model: Model, dialog: Dialog_): UpdateReturn => ({
  model: modifyFields(model, { maybeDialog: () => Option.some(dialog), maybeActionError: () => Option.none() }),
  commands: [FocusDialog()],
})

const closeDialog = (model: Model): Model => modifyFields(model, { maybeDialog: () => Option.none() })

const editForm = (model: Model, f: (form: Form.AccountForm) => Form.AccountForm): UpdateReturn => ({
  model: modifyFields(model, { form: f, maybeServerError: () => Option.none() }),
})

const leave = (model: Model, destination: Leave): UpdateReturn =>
  isDirty(model)
    ? openDialog(model, Dialog_.DiscardChanges({ leave: destination }))
    : { model, commands: [leaveCommand(destination)] }

const startMutation = (
  model: Model,
  toCommand: (accountId: string) => Command.Command<Message>,
): UpdateReturn =>
  model.isMutating
    ? { model }
    : {
        model: modifyFields(closeDialog(model), { isMutating: () => true, maybeActionError: () => Option.none() }),
        commands: [toCommand(model.accountId)],
      }

const withAccount = (model: Model, account: Account): Model =>
  modifyFields(model, {
    data: (current) =>
      Option.match(AsyncData.getData(current), {
        onNone: () => DetailAsyncData.Success({ data: { account, activeAccountCount: 0 } }),
        onSome: (data) => DetailAsyncData.Success({ data: { ...data, account } }),
      }),
  })

// UPDATE

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    // A late response for another account (the person navigated on) is dropped.
    SucceededFetchAccount: ({ accountId, data }) =>
      accountId !== model.accountId
        ? { model }
        : (isDirty(model) || model.isSaving) && !isArchived(data.account)
          ? { model: modifyFields(model, { data: () => DetailAsyncData.Success({ data }) }) }
          : {
              model: modifyFields(model, {
                data: () => DetailAsyncData.Success({ data }),
                form: () => Form.fromAccount(data.account),
                hasAttemptedSave: () => false,
              }),
            },
    FailedFetchAccount: ({ accountId, error }) =>
      accountId !== model.accountId
        ? { model }
        : {
            model: modifyFields(model, {
              data: (current) =>
                // Deleted elsewhere: show not-found rather than the stale account.
                error.isNotFound
                  ? DetailAsyncData.Failure({ error })
                  : Option.match(AsyncData.getData(current), {
                      onNone: () => DetailAsyncData.Failure({ error }),
                      onSome: (data) => DetailAsyncData.Stale({ data, error }),
                    }),
              maybeDialog: (current) => (error.isNotFound ? Option.none() : current),
            }),
          },
    // Another tab or device wrote: re-fetch quietly (skipped mid-mutation, which navigates away).
    ReceivedLiveChange: () =>
      model.isMutating ? { model } : { model, commands: [FetchAccount({ accountId: model.accountId })] },
    ClickedRetry: () => ({
      model: modifyFields(model, { data: () => DetailAsyncData.Loading() }),
      commands: [FetchAccount({ accountId: model.accountId })],
    }),

    ChangedName: ({ value }) => editForm(model, (form) => Form.setName(form, value)),
    ChangedTargetAmount: ({ value }) => editForm(model, (form) => Form.setTargetAmount(form, value)),
    ToggledGoal: () => editForm(model, (form) => Form.setGoalEnabled(form, !form.goalEnabled)),
    SubmittedForm: () =>
      Option.match(maybeAccount(model), {
        onNone: () => ({ model }),
        onSome: (account) => {
          if (model.isSaving || !isDirty(model)) {
            return { model }
          }
          return Option.match(Form.toUpdateRequest(model.form, account), {
            onNone: () => ({ model: modifyFields(model, { hasAttemptedSave: () => true }) }),
            onSome: (input) => ({
              model: modifyFields(model, {
                hasAttemptedSave: () => true,
                isSaving: () => true,
                maybeServerError: () => Option.none(),
              }),
              commands: [SaveAccount({ accountId: model.accountId, input })],
            }),
          })
        },
      }),
    SucceededSave: ({ account }) => ({
      model: modifyFields(withAccount(model, account), {
        form: () => Form.fromAccount(account),
        isSaving: () => false,
        hasAttemptedSave: () => false,
      }),
    }),
    FailedSave: ({ error }) => ({
      model: modifyFields(model, { isSaving: () => false, maybeServerError: () => Option.some(error) }),
    }),

    ClickedBack: () => leave(model, Leave.Back()),
    ClickedLeaveTo: ({ href }) => leave(model, Leave.ToHref({ href })),
    ClickedKeepEditing: () => ({ model: closeDialog(model) }),
    ClickedDiscard: () =>
      Option.match(model.maybeDialog, {
        onNone: () => ({ model }),
        onSome: (dialog) =>
          dialog._tag === 'DiscardChanges'
            ? { model: closeDialog(model), commands: [leaveCommand(dialog.leave)] }
            : { model: closeDialog(model) },
      }),

    ClickedArchive: () => openDialog(model, Dialog_.ConfirmArchive()),
    ConfirmedArchive: () => startMutation(model, (accountId) => ArchiveAccount({ accountId })),
    ClickedRestore: () => openDialog(model, Dialog_.ConfirmRestore()),
    ConfirmedRestore: () => startMutation(model, (accountId) => RestoreAccount({ accountId })),
    SucceededRestore: ({ account }) => ({
      model: modifyFields(withAccount(model, account), {
        isMutating: () => false,
        form: () => Form.fromAccount(account),
        data: (current) =>
          Option.match(AsyncData.getData(current), {
            onNone: () => current,
            onSome: (data) =>
              DetailAsyncData.Success({ data: { ...data, activeAccountCount: data.activeAccountCount + 1 } }),
          }),
      }),
    }),
    ClickedDelete: () => openDialog(model, Dialog_.ConfirmDelete()),
    ConfirmedDelete: () => startMutation(model, (accountId) => DeleteAccount({ accountId })),
    SucceededLeavingMutation: () => ({
      model: modifyFields(model, { isMutating: () => false }),
      commands: [NavigateBack()],
    }),
    FailedMutation: ({ error }) => ({
      model: modifyFields(model, { isMutating: () => false, maybeActionError: () => Option.some(error) }),
    }),
    DismissedDialog: () => ({ model: closeDialog(model) }),
    CompletedNavigate: () => ({ model }),
    CompletedFocus: () => ({ model }),
  })

// SUBSCRIPTION

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    accountDetailBeforeUnload: entry(
      { isDirty: Schema.Boolean },
      {
        modelToDependencies: (model) => ({ isDirty: isDirty(model) }),
        dependenciesToStream: ({ isDirty: dirty }) => (dirty ? Ui.beforeUnloadStream<Message>() : Stream.empty),
      },
    ),
    accountDetailLive: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () => Live.changes.pipe(Stream.map(() => Message.ReceivedLiveChange())),
      },
    ),
    accountDetailEscape: entry(
      { hasDialog: Schema.Boolean },
      {
        modelToDependencies: (model) => ({ hasDialog: Option.isSome(model.maybeDialog) }),
        dependenciesToStream: ({ hasDialog }) =>
          hasDialog ? Ui.escapeKeyStream(Message.DismissedDialog()) : Stream.empty,
      },
    ),
  }),
)

// VIEW

type H = HtmlBuilder<Message>

const backButton = (h: H): Html => Ui.iconButton(h, { onClick: Message.ClickedBack(), icon: 'chevronLeft', label: 'Back' })

const heroView = (account: Account, h: H): Html => {
  const hasGoal = account.goalEnabled && account.targetCents > 0
  const progress = getProgress(account.balanceCents, account.targetCents)
  return h.section(
    [h.Class('account-detail-hero'), h.AriaLabel('Balance')],
    [
      Ui.sectionLabel(h, 'Current Balance'),
      h.p([h.Class('account-detail-balance')], [formatCurrency(account.balanceCents)]),
      ...(hasGoal
        ? [
            h.p(
              [h.Class('account-detail-progress-label')],
              [`${Math.round(progress)}% of ${formatCurrency(account.targetCents)}`],
            ),
            h.div(
              [
                h.Class('account-detail-progress'),
                h.Role('progressbar'),
                h.AriaValuenow(Math.round(Math.min(progress, 100))),
                h.AriaValuemin(0),
                h.AriaValuemax(100),
                h.AriaLabel('Goal progress'),
              ],
              [
                h.div(
                  [
                    h.Class('account-detail-progress-fill'),
                    h.Style({ width: `${Math.min(progress, 100)}%` }),
                  ],
                  [],
                ),
              ],
            ),
          ]
        : []),
    ],
  )
}

type QuickAction = {
  href: string
  icon: Ui.IconName
  label: string
  tone: Ui.IconTone
  isEnabled: boolean
}

const quickActionView = (action: QuickAction, isGuarded: boolean, h: H): Html => {
  const button = !action.isEnabled
    ? Ui.iconButton(h, {
        onClick: Message.CompletedFocus(),
        icon: action.icon,
        label: action.label,
        tone: action.tone,
        size: 'Large',
        isDisabled: true,
      })
    : isGuarded
      ? Ui.iconButton(h, {
          onClick: Message.ClickedLeaveTo({ href: action.href }),
          icon: action.icon,
          label: action.label,
          tone: action.tone,
          size: 'Large',
        })
      : Ui.iconLink(h, { href: action.href, icon: action.icon, label: action.label, tone: action.tone, size: 'Large' })
  return h.div(
    [h.Class('account-detail-action'), h.DataAttribute('disabled', String(!action.isEnabled))],
    [button, h.span([h.Class('account-detail-action-label'), h.AriaHidden(true)], [action.label])],
  )
}

const quickActionsView = (data: DetailData, isGuarded: boolean, h: H): Html => {
  const { account } = data
  const isActive = !isArchived(account)
  const actions: ReadonlyArray<QuickAction> = [
    { href: depositRouter({ accountId: account.id }), icon: 'plus', label: 'Deposit', tone: 'Blue', isEnabled: isActive },
    {
      href: withdrawRouter({ accountId: account.id }),
      icon: 'minus',
      label: 'Withdraw',
      tone: 'Red',
      isEnabled: isActive && account.balanceCents > 0,
    },
    {
      href: `${transferRouter()}?from=${encodeURIComponent(account.id)}`,
      icon: 'arrowUpArrowDown',
      label: 'Transfer',
      tone: 'Default',
      isEnabled: isActive && data.activeAccountCount >= 2,
    },
    {
      href: transactionsRouter({ accountId: account.id }),
      icon: 'clock',
      label: 'History',
      tone: 'Default',
      isEnabled: true,
    },
  ]
  return h.nav(
    [h.Class('account-detail-actions'), h.AriaLabel('Quick actions')],
    actions.map((action) => quickActionView(action, isGuarded, h)),
  )
}

const archivedBannerView = (h: H): Html =>
  Ui.glassCard(
    h,
    [h.Class('account-detail-banner'), h.Role('status')],
    [
      h.div([h.Class('account-detail-banner-icon')], [Ui.icon(h, 'archivebox', 22)]),
      h.div(
        [h.Class('account-detail-banner-text')],
        [
          h.p([h.Class('account-detail-banner-title')], ['Archived']),
          h.p([h.Class('account-detail-banner-body')], ['Restore this account to deposit, withdraw or edit it.']),
        ],
      ),
    ],
  )

const formView = (model: Model, account: Account, h: H): Html => {
  const errors = Form.withServerError(
    Form.visibleErrors(Form.validate(model.form, { withInitialBalance: false }), model.hasAttemptedSave),
    model.maybeServerError,
  )
  const generalError = Option.filter(model.maybeServerError, (error) => Option.isNone(error.maybeField))
  return h.form(
    [h.Class('account-detail-form'), h.OnSubmit(Message.SubmittedForm()), h.Attribute('novalidate', '')],
    [
      Ui.sectionHeader(h, 'Details'),
      Form.fieldsView(h, {
        idPrefix: 'account-detail',
        form: model.form,
        errors,
        withInitialBalance: false,
        isDisabled: model.isSaving || isArchived(account),
        onName: (value) => Message.ChangedName({ value }),
        onInitialBalance: (value) => Message.ChangedName({ value }),
        onTargetAmount: (value) => Message.ChangedTargetAmount({ value }),
        onToggleGoal: Message.ToggledGoal(),
      }),
      ...Ui.maybeView(generalError, (error) =>
        Ui.fieldError(h, { message: error.message }),
      ),
      Ui.hiddenSubmit(h),
    ],
  )
}

const dialogView = (dialog: Dialog_, account: Account, h: H): Html =>
  Dialog_.match(dialog, {
    DiscardChanges: () =>
      Ui.discardChangesAlert(h, {
        id: 'account-detail-discard',
        onKeepEditing: Message.ClickedKeepEditing(),
        onDiscard: Message.ClickedDiscard(),
      }),
    ConfirmArchive: () =>
      Ui.alertDialog(h, {
        id: 'account-detail-archive',
        title: 'Archive Account',
        message: `Are you sure you want to archive "${account.name}"? This will hide it from your accounts list.`,
        actions: [
          { label: 'Cancel', style: 'Cancel', onClick: Message.DismissedDialog() },
          { label: 'Archive', style: 'Destructive', onClick: Message.ConfirmedArchive() },
        ],
        onDismiss: Message.DismissedDialog(),
      }),
    ConfirmRestore: () =>
      Ui.alertDialog(h, {
        id: 'account-detail-restore',
        title: 'Restore Account',
        message: `Are you sure you want to restore "${account.name}"? This will move it back to your accounts list.`,
        actions: [
          { label: 'Cancel', style: 'Cancel', onClick: Message.DismissedDialog() },
          { label: 'Restore', style: 'Default', onClick: Message.ConfirmedRestore() },
        ],
        onDismiss: Message.DismissedDialog(),
      }),
    ConfirmDelete: () =>
      Ui.actionSheet(h, {
        id: 'account-detail-delete',
        title: `Delete "${account.name}"?`,
        message: 'This account and its transactions will be permanently deleted. This can’t be undone.',
        actions: [{ label: 'Delete Account', style: 'Destructive', onClick: Message.ConfirmedDelete() }],
        cancel: { label: 'Cancel', style: 'Cancel', onClick: Message.DismissedDialog() },
      }),
  })

const toolbarView = (account: Account, model: Model, h: H): Html =>
  Ui.bottomToolbar(h, {
    leading: [
      isArchived(account)
        ? Ui.iconButton(h, {
            onClick: Message.ClickedRestore(),
            icon: 'arrowUturnBackward',
            label: 'Restore',
            tone: 'Blue',
            isDisabled: model.isMutating,
          })
        : Ui.iconButton(h, {
            onClick: Message.ClickedArchive(),
            icon: 'archivebox',
            label: 'Archive',
            isDisabled: model.isMutating,
          }),
    ],
    trailing: [
      Ui.iconButton(h, {
        onClick: Message.ClickedDelete(),
        icon: 'trash',
        label: 'Delete',
        tone: 'Red',
        isDisabled: model.isMutating,
      }),
    ],
  })

const loadedView = (model: Model, data: DetailData, h: H): Html => {
  const { account } = data
  const dirty = isDirty(model)
  return Ui.withDialog(h, {
    className: 'account-detail',
    page: Ui.page(h, {
        header: Ui.navBar(h, {
          title: account.name,
          leading: [backButton(h)],
          trailing: dirty
            ? [
                Ui.iconButton(h, {
                  onClick: Message.SubmittedForm(),
                  icon: 'checkmark',
                  label: 'Save',
                  tone: 'Primary',
                  isDisabled: model.isSaving,
                }),
              ]
            : [],
        }),
        content: [
          heroView(account, h),
          ...(isArchived(account) ? [archivedBannerView(h)] : []),
          quickActionsView(data, dirty, h),
          formView(model, account, h),
          ...Ui.maybeView(model.maybeActionError, (error) =>
            h.div([h.Class('account-detail-action-error')], [Ui.fieldError(h, { message: error })]),
          ),
        ],
        toolbar: toolbarView(account, model, h),
      }),
    maybeDialog: Option.map(model.maybeDialog, (dialog) => dialogView(dialog, account, h)),
  })
}

const notFoundView = (h: H): Html =>
  Ui.page(h, {
    header: Ui.navBar(h, { leading: [backButton(h)] }),
    content: [
      Ui.emptyState(h, {
        icon: 'exclamationmark',
        title: 'Account Not Found',
        body: 'This account may have been deleted.',
        actions: [Ui.pillLink(h, { href: homeRouter(), label: 'Go to Accounts', tone: 'Primary' })],
      }),
    ],
  })

const statusView = (content: Html, h: H): Html =>
  Ui.page(h, { header: Ui.navBar(h, { leading: [backButton(h)] }), content: [content] })

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  AsyncData.match(model.data, {
    onIdle: () => statusView(Ui.loadingState(h), h),
    onLoading: () => statusView(Ui.loadingState(h), h),
    onRefreshing: (data) => loadedView(model, data, h),
    onFailure: (error) =>
      error.isNotFound
        ? notFoundView(h)
        : statusView(Ui.errorState(h, { message: error.message, maybeRetry: Option.some(Message.ClickedRetry()) }), h),
    onStale: ({ data }) => loadedView(model, data, h),
    onSuccess: (data) => loadedView(model, data, h),
  }),
)
