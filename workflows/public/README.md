# Public workflow templates

Workflow templates are split into two directories:

- `workflows/private/` — private templates. Not included in this repository
  (excluded via `.gitignore`); this is the default for every new template.
- `workflows/public/` — templates explicitly designated as public.

`workflows/instantiate.py <template>` looks up `<template>.yaml` in
`private/` first, then `public/`, then the `workflows/` directory itself,
validates it (duplicate step ids, missing dependencies, cycles, required
inputs), records the mission graph in the ops DB, and prints the payload
used to sync the graph to the space UI.

No template is public by default; move a template here only after an
explicit decision to publish it, with personal details removed.
