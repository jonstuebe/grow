# Foldkit idioms used in Grow

Foldkit `0.171` (Elm architecture on Effect 4). These are the patterns the
foundation uses; follow them so every page reads the same. Real examples:
`src/client/pages/home/index.ts` (the reference page), `src/client/main.ts`
(root), `src/client/api.ts` (HTTP). When in doubt, read the `.d.ts` files in
`node_modules/foldkit/dist/<module>/` rather than guessing; they are well
commented.

## Page module shape

Every page in `src/client/pages/<page>/index.ts` exports exactly these, in this
section order (`// MODEL`, `// MESSAGE`, `// COMMAND`, `// INIT`, `// UPDATE`,
`// SUBSCRIPTION`, `// VIEW`):

```ts
export const Model = Schema.Struct({ ... })            // Effect Schema; the Model is plain immutable data
export type Model = typeof Model.Type

export const Message = defineMessageUnion({            // from 'foldkit/message'
  ClickedSave: {},
  ChangedName: { value: Schema.String },
  SucceededCreateAccount: { account: Account },
  FailedCreateAccount: { error: Schema.String },
})
export type Message = typeof Message.Type

export type UpdateReturn = Update.Return<Model, Message>
export const init = (params: { accountId: string }): UpdateReturn => ({ model, commands: [...] })
export const update = (model: Model, message: Message) => Message.match<UpdateReturn>(message, { ... })
export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(...)
export const view = Submodel.defineView<Model, Message>((model, h): Html => ...)
```

- **Message names** are past-tense facts: `Clicked*`, `Changed*`, `Pressed*`,
  `Succeeded*` / `Failed*` (results of a Command), `Completed*` (fire-and-forget
  Commands such as navigation).
- **`update` returns `{ model, commands? }`**. Never mutate; build the next
  Model with `modifyFields(model, { field: (current) => next })` from
  `foldkit/struct`, or a spread.
- **`init` runs on every visit** to the route (the root re-inits the page on
  each URL change), so fetching in `init` always gives fresh data.
- Use `Option` for maybe-values (`maybeError: Schema.Option(Schema.String)`),
  never `null`/`undefined` in the Model.

## Commands (side effects)

Side effects only happen in Commands. Define one per effect, with the Messages
it can produce:

```ts
export const CreateAccount = Command.define('CreateAccount', {
  args: { input: CreateAccountRequest },
  messages: [Message.SucceededCreateAccount, Message.FailedCreateAccount],
  execute: ({ input }) =>
    Api.createAccount(input).pipe(
      Effect.map((account) => Message.SucceededCreateAccount({ account })),
      Effect.catch((error) => Effect.succeed(Message.FailedCreateAccount({ error: error.message }))),
      Effect.provide(Api.layer),
    ),
})

// in update:
ClickedSave: () => ({ model: { ...model, isSaving: true }, commands: [CreateAccount({ input })] }),
```

A Command without args is `Command.define('Name', { messages, execute: effect })`
and is invoked as `Name()`. `execute` must never fail: catch every error into a
`Failed*` Message.

## HTTP

All HTTP goes through `src/client/api.ts`. Each function returns
`Effect<A, ApiRequestError, HttpClient>`; finish the pipeline with
`Effect.provide(Api.layer)` (Foldkit's fetch `Http.layer` plus the dev-user
header). `ApiRequestError.message` is user-presentable (server validation copy
for 422s); `code` and `maybeField` let you attach it to a field. Run requests
in parallel with `Effect.all([...], { concurrency: 'unbounded' })` (Home does).

## Async data

For loaded data use `AsyncData` (`foldkit`): define
`const XAsyncData = AsyncData.Schema(DataSchema, Schema.String)`, store
`XAsyncData.schema` in the Model, set `XAsyncData.Loading()` in `init`, then
`Success({ data })` / `Failure({ error })` (or `Stale({ data, error })` when a
refresh fails). Render with `AsyncData.match(model.data, { onIdle, onLoading,
onRefreshing, onFailure, onStale, onSuccess })`; `AsyncData.getData` gives an
`Option` of the data in any state.

## View

`h` is the HTML builder (`HtmlBuilder<Message>`): `h.div(attributes, children)`.

- Attributes: `h.Class`, `h.Style({ ... })`, `h.Href`, `h.Type`, `h.Value`,
  `h.Placeholder`, `h.Disabled`, `h.InputMode('decimal')`, `h.AriaLabel`,
  `h.Role`, `h.For`, `h.Id`.
- Events produce Messages: `h.OnClick(Message.ClickedSave())`,
  `h.OnInput((value) => Message.ChangedName({ value }))`,
  `h.OnChange((value) => ...)`, `h.OnSubmit(Message.SubmittedForm())` (prevents
  default), `h.OnKeyDown((key, modifiers) => ...)`,
  `h.OnFileChange((files) => ...)`.
- Lists: `h.keyed('div')(key, attributes, children)` so rows keep identity.
- Build the page with the design system: `Ui.page(h, { header, content, toolbar? })`
  and the primitives in `src/client/ui/` (see ARCHITECTURE.md). Don't restyle
  them; add page-local classes in your own CSS file.
- Text inputs are controlled: keep the string in the Model, render
  `h.Value(model.name)`, update on `OnInput`.

## Routing and navigation

- Routes live in `src/client/route.ts` (`defineRouteUnion`, `literal`,
  `slash`, `string`, `Route.mapTo`). Build hrefs with the router functions:
  `depositRouter({ accountId })`, `homeRouter()`.
- Plain `<a href>` links (`Ui.pillLink`, `Ui.iconLink`) are intercepted by the
  root and navigate client-side. Prefer links for navigation.
- Navigating from `update` (e.g. after a successful save) is a Command around
  `foldkit/navigation`:
  ```ts
  const NavigateHome = Command.define('NavigateHome', {
    messages: [Message.CompletedNavigateHome],
    execute: pushUrl(homeRouter()).pipe(Effect.as(Message.CompletedNavigateHome())),
  })
  ```
  `back()` (used by every stub's back button), `replaceUrl(url)` and
  `load(href)` (full page load) work the same way.

## Subscriptions (keyboard, timers, live updates)

Foldkit subscriptions are Effect `Stream`s declared from the Model. Each page
exports its own; the root already lifts every page's record with
`Subscription.lift` + `Subscription.aggregate`, gated so it runs only while
that page is shown. **Prefix keys with the page name** (they are global; a
duplicate throws at startup) and keep the `Subscription.Subscriptions<Model,
Message>` annotation (the root's types rely on it).

Physical-keyboard input for the keypad pages (verified working on `/deposit`):

```ts
import { Option, Stream } from 'effect'

export const subscriptions: Subscription.Subscriptions<Model, Message> = Subscription.make<Model, Message>()(
  (entry) => ({
    depositKeyboard: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.fromEventListener<KeyboardEvent>(document, 'keydown').pipe(
            Stream.map((event) => Ui.keypadKeyFromKeyboard(event.key)),
            Stream.filter(Option.isSome),
            Stream.map(({ value: key }) => Message.PressedKey({ key })),
          ),
      },
    ),
  }),
)
```

The first argument to `entry` is a Schema field map of dependencies read from
the Model; when they change the Stream restarts. Use `{}` for a Stream that
never depends on the Model. Effect 4 note: `Stream.filterMap` takes a
`Result`, not an `Option`, so use `map` + `filter(Option.isSome)` as above.

## Files (import / export)

`import { File } from 'foldkit'`: `File.select(['application/json'])` opens a picker
(`Effect<Option<File>>`), `File.readAsText(file)` reads it; both go in a
Command. `h.OnFileChange((files) => ...)` works for a visible `<input type="file">`.
For export, build a `Blob` from `JSON.stringify(document)` and click a
temporary `<a download>` inside a Command's `Effect.sync`.

## Effect 4 reminders

- `Schema.Literals([...])`, `Schema.optionalKey`, `Schema.OptionFromNullOr`.
- `Effect.catch` (not `catchAll`), `Option.fromNullishOr`.
- `Array.match(xs, { onEmpty, onNonEmpty })` from `effect`.

## Testing

Pure logic (update functions, amount parsing) gets Vitest tests next to the
page: `src/client/pages/<page>/<page>.test.ts` (happy-dom). Call `update`
directly and assert on the returned Model and its `commands` (see
`pages/home/home.test.ts`).
