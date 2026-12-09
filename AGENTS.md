# Notes for coding agents

## App help documents (`docs/help/`)

Halley's own AI agent answers users' questions about the app ("what does Publish do?", "why
can't I edit this?") from the documents in `docs/help/`. People read the same files. They go out
of date when the UI changes.

When your change alters something a user can see in the app (a label, a message, a button, when
something is disabled, a step in a flow), update the matching help document in the same piece of
work. The full step-by-step instructions are in [`docs/help/README.md`](docs/help/README.md).
Read that file before touching anything in `docs/help/`. In short:

```bash
pnpm help:stale
```

shows which documents need attention, and after editing a document these must pass:

```bash
pnpm help:labels
```

```bash
pnpm help:build
```

```bash
pnpm --filter @halley/workspace-runner exec vitest run test/app-help-skill.test.ts
```

Never edit `packages/workspace-runner/src/help-docs.generated.ts` or
`help-images.generated.ts` by hand.
