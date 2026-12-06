# Design standard: a thin shell over the host's UI

Taste does not survive a handoff. These are the shell's design facts, so a
change has an answer before it is drawn and a reviewer can name what it
violates. The values that are ours live in
[mobile/src/theme/theme.ts](../mobile/src/theme/theme.ts) over the generated
[mobile/src/theme/tokens.generated.ts](../mobile/src/theme/tokens.generated.ts),
owned by [mobile/AGENTS.md](../mobile/AGENTS.md).

## The facts

1. **The pixels are the host's.** The WebView page is the dsh web client,
   served and versioned by the host. The client draws no transcript, composer,
   or other chat surface.
2. **The shell is chrome, not a UI.** React Native draws one floating drawer,
   its grabber and orb, transient banners and toasts, and three small screens.
   Every pixel the chrome covers is a pixel of the host's page hidden.
3. **The client owns a few surfaces.** The multi-host registry and editor,
   appearance and notification settings, the error-log viewer, and Android
   notifications work with only the shell mounted.
4. **A host's page is not restyleable.** It carries its own type, colors,
   spacing and motion; injecting CSS or porting a design system would fork it
   and drift on every upstream change.
5. **Agents read this code cold.** A rule carried by taste drifts; one carried
   by a token or a gate holds.
6. **A page cannot be resized or inset to animate.** Its layout is settled for
   its viewport; resizing, scaling or pushing it down reflows the page and
   loses the reader's place.

## What follows

- **The page keeps the whole viewport.** The shell injects no script or
  stylesheet and wraps no page content. `HostWebView` fills the viewport for
  its whole life; shell chrome respects safe-area insets, the page does not
  (1, 2, 4).
- **The drawer floats; it never pushes.** A 32×4 grabber opens a 96 px drawer
  over the page: 108×64 bubbles, 8 px apart, and a 40 px orb. Opening it writes
  no layout to any WebView, so no page reflows or reloads and the page keeps
  every gesture. A new chrome row takes one of those seats (2, 6).
- **Pages move; they never resize.** Pages are one strip translated to the
  active index; every page keeps its exact size. A sweep costs
  `240 ms + 60 ms` per intermediate page, capped at 600 ms; reduced motion
  cuts. Scaling a page into a bubble is out (1, 2, 6).
- **Chrome takes the pin's tokens.** Drawer fill is the page base or raised
  layer, its divider the `borderL2` hairline, its type the `xsStrong13` /
  `xxxs11` roles, bubbles `bgLayer2` on `DshRadius.md`, the orb a pill. A raw
  color or numeric radius outside `mobile/src/theme/` fails a gate (2, 5).
- **Tokens are generated; semantics are ours.** `tokens.generated.ts` resolves
  the pin's `--dsw-*` CSS, so shell and page cannot drift; `theme.ts` adds only
  the AA inks, the running divider, an opaque menu fill and the OLED
  appearance (5).
- **No Material 3 port.** No per-screen native header (the navigator's is off;
  `mobile/src/screens/ui.tsx` draws the header), no `NavigationBar`, no
  `ColorScheme` remap of the page (1, 4).
- **Settings is the registry's home.** Add, rename, URL edit, enable/disable,
  removal, per-host certificate trust, **Test connection**, appearance,
  language, notifications, the battery exemption and About live behind the
  orb; a host's liveness is its bubble dot. The editor is a form sheet (2, 3).
- **Pooling is a design decision.** At most three WebViews stay live; the
  active host is never evicted, a released host reloads rather than appearing
  broken, and a visible page is never unmounted (2, 3).
- **Notifications are the shell's own surface.** Transient notifications,
  ongoing work rows and the foreground toast come from the roster folds; none
  needs the page mounted, and a tap opens the app on the posting host (3).
- **Motion is the host's inside the page.** The shell animates only its own
  transitions through `DshMotion`: drawer reveal, strip sweep, toast hold
  (1, 4).

## Deciding a chrome change

Answer in order; a blocked question sends the change back, not forward.

1. **Is this the page's job?** If the host's page can show it, it belongs
   there; file it upstream rather than drawing a second surface (1, 4).
2. **Which drawer seat does it take?** Grabber, bubble strip, settings orb, or
   an app screen reached from the orb. A fifth seat needs a decision note (2).
3. **What does it cost in idle pixels?** The drawer floats, so the cost is
   the region it covers while open, not a permanent inset; name the number and
   what the reader gains (2).
4. **Which existing token does it take?** An alias, shape step, type role or
   motion token. A new value is a decision note (5).
5. **What proves it?** A test rendering the real `ShellRoot` (with a stand-in
   host view) or the real screen through RNTL and asserting the rendered role
   or behavior — [docs/testing.md](testing.md) (1, 5).

## Enforcement

`verify_theme_native` rejects a hex or `rgb()`/`rgba()` color, a raw color
keyword other than `transparent`, and a numeric `borderRadius` under
`mobile/src/shell/`, `mobile/src/screens/` or `mobile/src/App.tsx`; it also
runs the token generator's `--check` mode, so a pin bump that moves the CSS
without a regeneration fails. Component tests render the shell in both
brightnesses and the OLED appearance and assert colors by palette role.
Whether a chrome change earns its pixels stays review's call, held against the
six facts above. The wire contract behind the page and the notification
pipeline is [docs/spec.md](spec.md).
