import type { Html, HtmlBuilder } from 'foldkit/html'

import type { Account } from '../../shared/entities'
import { formatCurrency, formatProgress, getProgress } from '../../shared/format'

/**
 * Glass account row with the progress fill behind it (app/index.tsx
 * `AccountRow`). Renders as a link to `href`. Not keyed: wrap it in
 * `h.keyed(...)(account.id, ...)` when mapping a list. `isSelected` marks the
 * account open beside the split-view sidebar (tablet and desktop).
 */
export const accountRow = <Message>(h: HtmlBuilder<Message>, config: { account: Account; href: string; isSelected?: boolean }): Html => {
  const { account } = config
  const progress = getProgress(account.balanceCents, account.targetCents)
  const fillPercent = account.goalEnabled ? Math.min(progress, 100) : 0
  const subtitle = account.goalEnabled
    ? `${formatCurrency(account.balanceCents)} of ${formatCurrency(account.targetCents)}`
    : formatCurrency(account.balanceCents)

  // No fill element at 0% (goal-less or empty): its edge line would show as a sliver.
  return h.a(
    [
      h.Href(config.href),
      h.Class(config.isSelected === true ? 'ui-surface ui-pressable ui-account-row is-selected' : 'ui-surface ui-pressable ui-account-row'),
      ...(config.isSelected === true ? [h.AriaCurrent('page')] : []),
    ],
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
