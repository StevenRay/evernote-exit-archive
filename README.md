# Evernote Exit Archive

A local, dependency-free CLI for turning Evernote exports into a durable archive you can keep after canceling Evernote.

It supports two workflows:

- **ENEX mode:** Converts official `.enex` files exported from Evernote Desktop into Markdown, HTML, extracted attachments, and indexes.
- **macOS cache mode:** Experimental mode that reads the local Evernote Desktop cache on macOS to create a lower-fidelity archive without manually exporting every notebook.

## Privacy

This tool runs locally. It does not upload notes, attachments, or account data anywhere.

Do not commit your generated archive or `.enex` files to GitHub. They contain your private notes and attachments. The included `.gitignore` blocks the common archive/export paths.

## Requirements

- Node.js 18 or newer
- Evernote Desktop for official `.enex` export
- macOS only for `--from-evernote-cache`
- `sqlite3` command line tool for cache mode, included on many macOS systems

## Install

Clone the repo and run from the project folder:

```bash
npm test
```

You can run the CLI directly:

```bash
node ./src/evernote-exit.mjs --help
```

Or through npm:

```bash
npm run archive -- --help
```

## Option 1: Archive Official ENEX Exports

This is the most stable and highest-fidelity path.

In Evernote Desktop, export notebooks as `.enex` files. Recommended settings:

- Format: `ENEX`
- Include note attributes/metadata
- Use one file per notebook when possible
- Save all `.enex` files into one folder, for example `~/Desktop/evernote-export`

Then run:

```bash
npm run archive -- --input ~/Desktop/evernote-export --output ~/Documents/EvernoteArchive
```

Useful checks:

```bash
npm run archive -- --input ~/Desktop/evernote-export --output ~/Documents/EvernoteArchive --dry-run
npm run archive -- --input ~/Desktop/evernote-export --output ~/Documents/EvernoteArchive --markdown-only
```

## Option 2: Archive the macOS Evernote Cache

This is the low-click path for people with many notebooks.

```bash
npm run archive -- --from-evernote-cache --output ~/Documents/EvernoteCacheArchive
```

Dry run first:

```bash
npm run archive -- --from-evernote-cache --output ~/Documents/EvernoteCacheArchive --dry-run
```

Cache mode reads from the default Evernote Desktop support folder:

```text
~/Library/Containers/com.evernote.Evernote/Data/Library/Application Support/Evernote
```

If your Evernote cache is somewhere else:

```bash
npm run archive -- --from-evernote-cache --cache-root "/path/to/Evernote" --output ~/Documents/EvernoteCacheArchive
```

### Cache Mode Limits

Cache mode relies on Evernote's private local database and resource cache. It worked for the original use case, but Evernote does not document this format and can change it at any time.

Cache mode preserves:

- notebook grouping
- titles
- created/updated dates
- tags
- searchable note text
- locally cached attachments

Cache mode may not preserve:

- full rich Evernote formatting
- all embedded layout semantics
- data not present in the local cache
- deleted/trash notes, unless they are still active in the local cache tables

For long-term backup, keep official `.enex` exports when you can.

## Output

The archive layout is:

```text
EvernoteArchive/
  Archive_README.md
  Cache_Archive_README.md       # cache mode only
  manifest.json
  index.csv
  index.md
  notebooks/
    Notebook Name/
      2024-01-12-0001-note-title.md
      2024-01-12-0001-note-title.html
      _attachments/
  tags/
    tag-name.md
```

Use:

- `index.md` for browsing by notebook
- `index.csv` for spreadsheet/search workflows
- `manifest.json` for scripts or validation
- `notebooks/` for the actual note files and attachments
- `tags/` for tag-based indexes

## Before Canceling Evernote

Do these checks before canceling a paid subscription or deleting an account:

1. Open `index.md` and search for several old notes you care about.
2. Open important notebooks and confirm the notes are readable.
3. Open representative attachments: PDFs, scans, images, audio, and office files.
4. Back up the completed archive to another disk or cloud provider.
5. Keep original `.enex` exports if you made them.

Canceling a subscription is lower risk than deleting the account. Do not delete the Evernote account until you have spot-checked your archive.

## Why Not the Evernote API?

The API route requires developer credentials and account authorization. For people trying to leave Evernote, the official desktop export and local cache are simpler and avoid creating another dependency on the account.

## License

MIT
