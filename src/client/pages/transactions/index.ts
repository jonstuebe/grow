import { Effect, Schema } from 'effect'
import { Command, Submodel, Subscription, type Update } from 'foldkit'
import type { Html } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back } from 'foldkit/navigation'

import * as Ui from '../../ui'

/**
 * Transactions (`/accounts/:accountId/transactions`).
 *
 * STUB: owned by the worker implementing this page. Keep the exported names
 * (Model, Message, init, update, view) and the init signature; the root
 * (`src/client/main.ts`) depends only on those. See `pages/home` for the
 * reference implementation and docs/FOLDKIT_NOTES.md for idioms.
 */

// MODEL

export const Model = Schema.Struct({ accountId: Schema.String })
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedBack: {},
  CompletedNavigateBack: {},
})
export type Message = typeof Message.Type

// COMMAND

export const NavigateBack = Command.define('NavigateBack', {
  messages: [Message.CompletedNavigateBack],
  execute: back().pipe(Effect.as(Message.CompletedNavigateBack())),
})

// INIT

export type UpdateReturn = Update.Return<Model, Message>

/** Called by the root every time this route is entered. */
export const init = (params: { accountId: string }): UpdateReturn => ({ model: { accountId: params.accountId } })

// UPDATE

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ClickedBack: () => ({ model, commands: [NavigateBack()] }),
    CompletedNavigateBack: () => ({ model }),
  })

// SUBSCRIPTION

/**
 * Streams this page listens to (keyboard, timers, live updates). The root
 * lifts them and runs them only while this page is shown. Keys are global
 * across pages, so prefix each with the page name (e.g. `transactionsKeyboard`).
 */
export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(() => ({}))

// VIEW

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  Ui.page(h, {
    header: Ui.largeTitleHeader(h, {
      title: 'Transactions',
      leading: [Ui.iconButton(h, { onClick: Message.ClickedBack(), icon: 'chevronLeft', label: 'Back' })],
    }),
    content: [
      Ui.glassCard(h, [], [
        h.p([h.Class('ui-text-body ui-text-secondary'), h.Style({ margin: '0' })], ['Coming soon.']),
        h.p([h.Class('ui-text-footnote ui-text-secondary')], [`Account ${model.accountId}`]),
      ]),
    ],
  }),
)
