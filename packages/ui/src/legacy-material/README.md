# Archived material skin

Source snapshot of the previous dark/light skeuomorphic skin. Retained for future
design work alongside the shared React controls in `../components`.

These styles have no build entry, package export, runtime import or fixture.
All current surfaces use the modern styles in `../styles`, including the website
and standalone UI examples. Do not add this directory to the current build.

The original stylesheet order was the scoped Tailwind output from `foundation.css`,
then `tokens.css`, `controls.css` and `forms.css`. The snapshot includes the later
opt-in flat overrides; the material appearance was the default without that opt-in.
