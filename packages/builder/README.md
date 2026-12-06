# MotionHarness Builder

Pro uses normal TypeScript/React compilation and shared React/SDK platform building. buildReactComposition type-checks source, bundles author and host entries, and emits a declaration-discovery module. The CLI executes that module in a controlled browser and validates the result before activation.

Builder does not interpret metadata expressions through an AST or generate a parallel JSON tree. Local image/font/video imports become content references with retained original bytes. Code and discovery artifacts share a build identity.

Standard uses `buildStandardProject`: normal browser modules and optional project Vite configuration, explicit metadata from `mh.json`, and persistent scene factories. It does not build a React/SDK platform or discover Pro component declarations. Both paths keep build output outside the project snapshot.
