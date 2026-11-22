# @motionharness/ui

Private workspace package for MotionHarness's shared React controls and current
dark/light visual system: neutral planes, fine borders, orange emphasis and glass
overlays. It has no dependency on Studio, the authoring SDK,
or the animation runtime.

```tsx
import { UiProvider, UiSurface } from '@motionharness/ui/provider';
import { Button } from '@motionharness/ui/button';
import '@motionharness/ui/styles.css';

<UiProvider theme="dark" labels={{ close: '关闭' }}>
  <UiSurface><Button>创建</Button></UiSurface>
</UiProvider>
```

Import controls from individual subpaths or the package root. `UiProvider`
supplies labels and creates a themed body-level portal for dialogs, selects,
menus, popovers, and tooltips. Hosts with their own portal can pass
`portalContainer`; that element must carry `data-mh-ui` and
`data-mh-ui-theme="dark"` or `"light"`. `UiSurface` marks normal UI regions.
The host controls theme persistence and locale; the library defaults to dark
and to the English close label. Its CSS is scoped to UI regions and stops at
`data-mh-scene`, so authored animation content stays isolated.

The current skin is the only runtime style. Surfaces and portals need no separate
skin attribute or Studio stylesheet to render it, including overlay animations
and reduced-motion behavior.

Studio-specific editors, panels, and workspace chrome remain in @motionharness/studio.

## Content panels and primary actions

`Panel` from `@motionharness/ui/panel` is the shared surface for account details,
forms and template experiences. It supplies a fine border, neutral background,
10 px corners and theme-aware shadows. Use `asChild` with the existing section,
article or form. The page supplies padding and layout.

`Button` uses the same orange outline and tinted fill for a primary action in
Studio and the standalone UI examples. `variant="solid"` supplies the filled
orange action used by the website's community entry. Use `variant="outline"`
for a neutral action, `ghost` for a quiet action, and `destructive` for deletion.

The gallery's “白底按钮” section in “交互状态” shows the daylight treatments in use.
Template Community examples use its own stylesheet for neutral actions, icon
controls, and the selected state of a filter. Website navigation triggers and
login cards use the shared `data-mh-ui-button="navigation"` and
`data-mh-ui-button="card"` treatments on native buttons or links. Hosts
provide their spacing, border width, and native semantics.

## Glass and drawing details

`GlassSurface` and `GlassToolbar` from `@motionharness/ui/glass` share Studio's
frosted material, diagonal reflections, moving rim and dark/light palettes.
`variant="dense"` keeps notes readable over a bright picture; `variant="edge"`
adds the reflected rim to a control already sitting on glass. Use `asChild` to
retain the child's DOM element, native events and form behavior. `active` lights
the rim. Blur stays on the host surface, so repainting the picture does not filter
a clipped pseudo-element. Hosts own placement and available width.

Backdrop filters and their material tokens live in `src/styles/backdrops.css`
and `src/styles/materials.css`. Existing custom surfaces can opt into the same
filter with `data-mh-ui-backdrop=""`, or `"tag"` for small labels, while keeping
their own layout, fill and border. Menus, tooltips, notices and dialog veils use
this rendering rule automatically. A surface inside another glass surface keeps
its tint and edges without adding another blur. Floating submenus use the themed
portal, so their glass still samples the picture outside the parent menu.
Glass dialogs provide their own blur; the adjacent veil only dims the picture.

Keep independently floating controls in front of the glass panels they overlap.
Place the authored picture in its own stacking context below those panels;
flattening it together with floating glass lets another panel filter those
controls again. These UI rules still stop at `data-mh-scene`.

`GlassToolbar` groups actions in their native tab order. It supplies the shared
spacing and compact slider presentation without introducing another keyboard model.

`Annotation`, `CornerFrame` and `ConnectorLine` are exported from
`@motionharness/ui/decoration`. `CornerFrame active` marks a selection; hover and
keyboard focus also light its corners. It can wrap an existing button with
`asChild`. `ConnectorLine` accepts an ordinary SVG `d`, `viewBox` and optional
`gradientTransform`; the host owns coordinate calculation. Its path draws in,
then a warm highlight follows it. `pulse={false}` keeps a plain line. Glass rim
and connector motion follow `prefers-reduced-motion`.

The standalone fixture opens on “材质与线条”: a movable picture behind real glass
controls, a note, selected corners and a connection to the timeline. The other
tabs retain the input, state and editor-control examples. The materials examples
use the standalone UI package. The “Studio 实例” tab renders Studio's export
status, marker settings and preview performance notice with their production
components and stylesheet.

## Composite controls

`ButtonGroup` from `@motionharness/ui/button-group` owns joined edges, dividers,
corner radii and press/focus feedback without increasing button dimensions. It accepts buttons and other controls as
direct children. Use `variant="separated"` for spaced actions and
`orientation="vertical"` for a stacked presentation. A group retains each
child's native tab order; it does not turn actions into tabs or a radio group.
Use outline buttons for neutral actions and `aria-pressed` for toggle state.
Hosts own placement and available width; avoid overriding child borders or shadows.
The enclosure preserves native button dimensions, and a grouped `Fader` stretches
to those buttons' height instead of introducing its own toolbar height.

For a compact toolbar, use `size="sm"` on `ButtonGroup`, `size="sm"` on text
buttons and `size="icon-sm"` on icon buttons. They share a 28 px height, a 28 px
icon-button width, 6 px corners and a 1 px border. Text buttons and compound
instruments keep the width their contents need. The default, `xs` and `lg` sizes
use 30, 24 and 36 px respectively; an unsized group retains its children's sizes.
These dimensions live in the UI tokens, rather than host-specific CSS.

`ControlFrame` from `@motionharness/ui/control-frame` gives an editable readout,
meter or other compound instrument the same enclosure and `size` values. It
preserves native focus, input events and form submission; `asChild` retains an
existing host element. Its border is painted inside the frame without reducing
the height of its children. For example:

```tsx
<ControlFrame size="sm" aria-label="Monitor volume">
  <Button size="icon-sm" variant="ghost" aria-label="Mute">♪</Button>
  <Input name="gain" aria-label="Gain" defaultValue="0" style={{ width: 36 }} />
  <span>dB</span>
</ControlFrame>
```

Use `Fader` from `@motionharness/ui/fader` for sliders with a visible grip. It owns the cap,
grab area and endpoint clearance. Use `track="well"` for a neutral backplate,
`density="compact"` for a compact instrument, and `readout` for a formatted value.
The same component works by itself, inside a joined group and inside a popup;
it needs no host-specific grip, border, padding or readout CSS.

```tsx
<ButtonGroup aria-label="Zoom">
  <Button variant="outline" onClick={decrease}>−</Button>
  <Fader aria-label="Zoom" value={[zoom]} min={0} max={6} onValueChange={change} />
  <Button variant="outline" onClick={increase}>+</Button>
</ButtonGroup>
<Fader track="well" density="compact" aria-label="View zoom"
  value={[percent]} min={50} max={250} onValueChange={changePercent}
  readout={`${percent}%`} />
```

`Fader` keeps the standard `Slider` value, keyboard, disabled, form and gesture
callbacks. Its `className` and `style` apply to the outer layout element; ARIA
labels, refs and interaction props reach the slider. Hosts retain value mapping
and formatting, such as logarithmic timeline zoom or monitor percentages.

`Slider` remains the lower-level primitive, including its existing
`appearance="fader"` and `trackAppearance="well"` options. `RangeInput` supplies the
same skin around a native HTML range input when a host needs native change,
pointer and keyboard events. Drafts, preview, commit and cancellation stay with
the host; these controls do not introduce a second editing model.

The fixture in `fixtures/foundation.tsx` includes both themes, joined and
separated groups, a single-child group, toggles, faders, disabled controls and
portaled content. Studio's `fixtures/controls.tsx` exercises these components
with the full Studio stylesheet and responsive toolbar.

After building UI and Studio, run `node scripts/verify-studio-controls.mjs` for
browser checks of button dimensions, endpoint clearance, grip acquisition,
backplates and readouts in both themes and narrow menus. The same check runs in
`pnpm check --browser` and `pnpm check --capture`.

After building UI and Studio, run `pnpm exec vite --host 127.0.0.1` from the
workspace root and open `/packages/ui/fixtures/` or `/packages/studio/fixtures/controls.html`.
Check only the states supported by each control, including keyboard focus and
disabled state. Shared UI CSS must still stop at `data-mh-scene`.

## Editor controls and responsive forms

The library also exports `Dial`, `Meter`, `FieldGroup`/`Field`, `PanelSection`,
`Notice`, `Help` and `ActionBar` from matching subpaths.
`ButtonGroup` supports `variant="segmented"` for selectable actions.
`Badge` supports `size="sm"` for compact status and `tone="accent"` for emphasis.

Use `ColorSwatch` for a preset, `ColorPicker` for the multicolor custom slot in
a palette, and `ColorInput` for a field showing its current color. All three
are exported from `@motionharness/ui/swatch` with `Thumbnail`. Both the picker
and input use the browser's native color control.

`FieldGroup` establishes a CSS container. Responsive fields switch between
stacked and inline layouts using that container's width, independently of the
window width. `FieldHeader`, `FieldLabel`, `FieldActions`, `FieldControl`,
`FieldDescription` and `FieldMessage` compose the same field in either layout.
Use `htmlFor` and control `id` for native label association; hosts retain value,
validation and submission ownership. Compact/comfortable density controls
spacing and input height within the same visual system.

`PanelSection` keeps its contents mounted while collapsed. `Notice` accepts an
explicit tone, title, optional dismiss callback and localized dismiss label.
`NoticeDescription` supplies secondary copy, while diagnostic disclosures and
raw `<pre>` text use the same shared skin.

For a failure the user can act on, use `DiagnosticNotice` from
`@motionharness/ui/notice`. Supply a short title, one useful next step, and the
original diagnostic text. The component handles the theme, disclosure and
copy feedback. The host decides which action to offer and where the notice
appears. For an inline notice that should start open and stay visible as a
compact row when collapsed, pass localized `collapseLabels`.

Use `NoticeStack` and `Notice portal` for monitor feedback. The stack renders a
themed, scrollable outlet beside its children; nested notices move there without
remounting the scene or creating a second message store. Without a stack, a
portalled notice renders inline. Plain `Notice` remains inline even inside a stack.

```tsx
import { Notice, NoticeDescription, NoticeStack } from '@motionharness/ui/notice';

<NoticeStack style={{ maxHeight: 'calc(100% - 72px)' }}>
  <Preview />
  <Notice portal tone="warning" onDismiss={dismiss} dismissLabel="关闭">
    <p>此元素未开放拖动。</p>
    <NoticeDescription>建议：让这个元素的位置可以拖动调整。</NoticeDescription>
    <Button type="button" onClick={copySuggestion}>复制建议</Button>
  </Notice>
</NoticeStack>
```

Place the stack in a positioned UI region outside authored/scaled content. Hosts
can reserve space for nearby controls through ordinary layout props such as
`style.maxHeight`; material, padding, stacking, scrolling and theme stay shared.
Portalled notices keep their own callbacks and native text/scroll behavior while
stopping gesture/shortcut bubbling. Hosts with capture handlers must scope them
to their actual DOM surface, as React portals retain their source ancestry.
Values, localization, diagnostics, clipboard calls and retry/dismiss state remain
with the host. `fixtures/notices.html` demonstrates the standalone UI version;
Studio's matching fixture exercises its real canvas and monitor controls.

`Help` keeps static explanations in tooltips and interactive content in popovers.
`ActionBar` supplies wrapping and spacing while hosts supply the actions.

`Dial` shares pointer capture/lock, Shift fine adjustment, keyboard stepping and
cancellation through `useNumericDrag`. Values, bounds, formatting, adjustment
and commit/cancel callbacks remain controlled. Hosts with mutable editing
identity can provide `readVersion`, `subscribeVersion` and a reset key to cancel
stale gestures. Studio adapts its existing edit context to these hooks; the UI
package does not depend on Studio, the SDK, a project session, or audio resources.
`Meter` receives display values and thresholds; hosts own sampling and polling.

The editor-controls fixture covers responsive forms, retained drafts, dials,
meters, notices, color/media surfaces and action groups in both themes.
