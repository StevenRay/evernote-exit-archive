# Contributing

Keep the tool local-first and dependency-light.

## Priorities

- Preserve user data accurately.
- Avoid network calls.
- Keep generated archives out of the repo.
- Prefer official ENEX behavior over private cache assumptions.
- Label cache-mode behavior clearly when it depends on Evernote internals.

## Development

```bash
npm test
node ./src/evernote-exit.mjs --help
```

Use the small fixture under `test/fixtures/` for parser tests. Do not add real Evernote exports, archives, or personal attachments to the repo.
