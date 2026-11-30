import type { Html, HtmlBuilder } from 'foldkit/html'

import type { Account } from '../../shared/entities'
import { formatCurrency, formatProgress, getProgress } from '../../shared/format'

/**
 * Glass account row with the progress fill behind it (app/index.tsx
 * `AccountRow`). Renders as a link to `href`. Not keyed: wrap it in
 * `h.keyed(...)(account.id, ...)` when mapping a list.
 */
export const accountRow = <Message>(h: HtmlBuilder<Message>, config: { account: Account; href: string }): Html => {
  const { account } = config
  const progress = getProgress(account.balanceCents, account.targetCents)
  const fillPercent = account.goalEnabled ? Math.min(progress, 100) : 0
  const subtitle = account.goalEnabled
    ? `${formatCurrency(account.balanceCents)} of ${formatCurrency(account.targetCents)}`
    : formatCurrency(account.balanceCents)

  // No fill element at 0% (goal-less or empty): its edge line would show as a sliver.
  return h.a(
    [h.Href(config.href), h.Class('ui-surface ui-pressable ui-account-row')],
    [
      ...(fillPercent > 0
        ? [
            h.div(
              [
                h.Class('ui-account-row-fill'),
                h.DataAttribute('complete', String(fillPercent >= 100)),
                h.Style({ width: `${fillPercent}%` }),
                h.AriaHidden(true),
              ],
              [],
            ),
          ]
        : []),
      h.div(
        [h.Class('ui-account-row-content')],
        [
          h.div(
            [h.Class('ui-account-row-text')],
            [h.span([h.Class('ui-account-row-title')], [account.name]), h.span([h.Class('ui-account-row-subtitle')], [subtitle])],
          ),
          ...(account.goalEnabled
            ? [h.span([h.Class('ui-account-row-percent')], [formatProgress(account.balanceCents, account.targetCents)])]
            : []),
        ],
      ),
    ],
  )
}
