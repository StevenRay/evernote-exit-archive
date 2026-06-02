#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.1.0";

const MIME_EXTENSIONS = new Map([
  ["application/pdf", ".pdf"],
  ["application/zip", ".zip"],
  ["application/msword", ".doc"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"],
  ["application/vnd.ms-excel", ".xls"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"],
  ["application/vnd.ms-powerpoint", ".ppt"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"],
  ["audio/mpeg", ".mp3"],
  ["audio/mp4", ".m4a"],
  ["audio/wav", ".wav"],
  ["image/gif", ".gif"],
  ["image/heic", ".heic"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/tiff", ".tiff"],
  ["image/webp", ".webp"],
  ["text/plain", ".txt"],
  ["text/html", ".html"],
  ["video/mp4", ".mp4"],
  ["video/quicktime", ".mov"]
]);

const HTML_VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }

  if (args.fromEvernoteCache) {
    if (!args.output) {
      printHelp();
      process.exitCode = 1;
      return;
    }
    await archiveFromEvernoteCache({
      cacheRoot: args.cacheRoot,
      outputDir: path.resolve(args.output),
      dryRun: args.dryRun
    });
    return;
  }

  if (!args.input || !args.output) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const inputDir = path.resolve(args.input);
  const outputDir = path.resolve(args.output);
  const files = await findEnexFiles(inputDir);

  if (files.length === 0) {
    throw new Error(`No .enex files found under ${inputDir}`);
  }

  if (args.dryRun) {
    console.log(`Found ${files.length} ENEX file(s):`);
    for (const file of files) console.log(`- ${file}`);
    return;
  }

  await mkdir(outputDir, { recursive: true });
  await mkdir(path.join(outputDir, "notebooks"), { recursive: true });
  await mkdir(path.join(outputDir, "tags"), { recursive: true });

  const archive = {
    generatedAt: new Date().toISOString(),
    inputDir,
    outputDir,
    sourceFiles: files,
    notes: [],
    totals: {
      notebooks: 0,
      notes: 0,
      attachments: 0,
      tags: 0,
      bytes: 0
    }
  };

  const seenNotebookNames = new Map();

  for (const file of files) {
    const notebookName = uniqueName(cleanNotebookName(path.basename(file, path.extname(file))), seenNotebookNames);
    const notebookDir = path.join(outputDir, "notebooks", notebookName);
    const attachmentDir = path.join(notebookDir, "_attachments");

    await mkdir(notebookDir, { recursive: true });
    await mkdir(attachmentDir, { recursive: true });

    let count = 0;
    for await (const noteXml of streamNotes(file)) {
      count += 1;
      const note = parseNote(noteXml, { notebookName, ordinal: count });
      const written = await writeNote(note, {
        notebookDir,
        attachmentDir,
        outputDir,
        markdownOnly: args.markdownOnly
      });

      archive.notes.push(written);
      archive.totals.notes += 1;
      archive.totals.attachments += written.attachments.length;
      archive.totals.bytes += written.attachments.reduce((sum, item) => sum + item.bytes, 0);

      if (archive.totals.notes % 100 === 0) {
        console.log(`Archived ${archive.totals.notes} notes...`);
      }
    }

    console.log(`Archived ${count} notes from ${path.basename(file)} as notebook "${notebookName}".`);
  }

  archive.totals.notebooks = new Set(archive.notes.map((note) => note.notebook)).size;
  archive.totals.tags = new Set(archive.notes.flatMap((note) => note.tags)).size;

  await writeArchiveIndexes(archive);
  printSummary(archive);
}

function parseArgs(argv) {
  const args = {
    input: "",
    output: "",
    dryRun: false,
    fromEvernoteCache: false,
    help: false,
    markdownOnly: false,
    cacheRoot: ""
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--input" || arg === "-i") args.input = argv[++index] || "";
    else if (arg === "--output" || arg === "-o") args.output = argv[++index] || "";
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--from-evernote-cache") args.fromEvernoteCache = true;
    else if (arg === "--cache-root") args.cacheRoot = argv[++index] || "";
    else if (arg === "--markdown-only") args.markdownOnly = true;
    else throw new Error(`Unknown option: ${arg}`);
  }

  return args;
}

function printHelp() {
  console.log(`Evernote Exit Archive ${VERSION}

Usage:
  node ./src/evernote-exit.mjs --input <enex-folder> --output <archive-folder>
  node ./src/evernote-exit.mjs --from-evernote-cache --output <archive-folder>

Options:
  -i, --input <folder>      Folder containing .enex exports
  -o, --output <folder>     Destination archive folder
      --from-evernote-cache Archive directly from the local Evernote desktop cache
      --cache-root <folder> Evernote support folder, if not using the default
      --dry-run             List ENEX files without writing archive output
      --markdown-only       Skip companion HTML note files
  -h, --help                Show this help
`);
}

async function findEnexFiles(dir) {
  const results = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".enex")) results.push(fullPath);
    }
  }

  await walk(dir);
  return results.sort((a, b) => a.localeCompare(b));
}

async function archiveFromEvernoteCache(options) {
  const cache = await findEvernoteCache(options.cacheRoot);
  const notes = sqliteJson(cache.remoteGraphDb, `select
      n.id,
      n.label as title,
      n.created,
      n.updated,
      n.editor_author as author,
      n.source,
      n.source_URL as sourceUrl,
      n.source_application as sourceApplication,
      n.parent_Notebook_id as notebookId,
      c.content
    from Nodes_Note n
    left join Offline_Search_Note_Content c on c.id = n.id
    where n.deleted is null
    order by coalesce(n.updated, n.created) asc`);
  const notebooks = sqliteJson(cache.remoteGraphDb, "select id, label from Nodes_Notebook");
  const tags = sqliteJson(cache.remoteGraphDb, "select id, label from Nodes_Tag");
  const noteTags = sqliteJson(cache.remoteGraphDb, "select Note_id as noteId, Tag_id as tagId from NoteTag");
  const attachments = sqliteJson(cache.remoteGraphDb, `select
      id,
      filename,
      mime,
      dataHash,
      dataSize,
      parent_Note_id as noteId,
      isDownloadedLocally
    from Attachment
    where isActive = 1`);

  if (options.dryRun) {
    console.log(`Evernote cache: ${cache.supportDir}`);
    console.log(`Notes: ${notes.length}`);
    console.log(`Notebooks: ${notebooks.length}`);
    console.log(`Attachments: ${attachments.length}`);
    console.log(`Tags: ${tags.length}`);
    return;
  }

  await mkdir(options.outputDir, { recursive: true });
  await mkdir(path.join(options.outputDir, "notebooks"), { recursive: true });
  await mkdir(path.join(options.outputDir, "tags"), { recursive: true });

  const notebookById = new Map(notebooks.map((notebook) => [notebook.id, notebook.label || "Unfiled"]));
  const tagById = new Map(tags.map((tag) => [tag.id, tag.label]));
  const tagsByNote = groupBy(noteTags, "noteId");
  const attachmentsByNote = groupBy(attachments, "noteId");
  const seenNotebookNames = new Map();
  const notebookNames = new Map();
  const archive = {
    generatedAt: new Date().toISOString(),
    inputDir: cache.supportDir,
    outputDir: options.outputDir,
    sourceFiles: [cache.remoteGraphDb, cache.resourceRoot],
    notes: [],
    totals: {
      notebooks: 0,
      notes: 0,
      attachments: 0,
      tags: 0,
      bytes: 0
    }
  };

  for (let index = 0; index < notes.length; index += 1) {
    const row = notes[index];
    const rawNotebookName = notebookById.get(row.notebookId) || "Unfiled";
    if (!notebookNames.has(row.notebookId || rawNotebookName)) {
      notebookNames.set(row.notebookId || rawNotebookName, uniqueName(cleanNotebookName(rawNotebookName), seenNotebookNames));
    }
    const notebookName = notebookNames.get(row.notebookId || rawNotebookName);
    const notebookDir = path.join(options.outputDir, "notebooks", notebookName);
    const attachmentDir = path.join(notebookDir, "_attachments");

    await mkdir(notebookDir, { recursive: true });
    await mkdir(attachmentDir, { recursive: true });

    const cacheNote = {
      title: normalizeWhitespace(row.title) || `Untitled ${index + 1}`,
      notebook: notebookName,
      ordinal: index + 1,
      created: evernoteMsToIso(row.created),
      updated: evernoteMsToIso(row.updated),
      tags: (tagsByNote.get(row.id) || []).map((item) => tagById.get(item.tagId)).filter(Boolean),
      enml: plainTextToEnml(row.content || ""),
      attributes: {
        author: row.author || "",
        source: row.source || "",
        "source-url": row.sourceUrl || "",
        "source-application": row.sourceApplication || ""
      },
      resources: await cacheResourcesForNote(row.id, attachmentsByNote.get(row.id) || [], cache.resourceRoot)
    };

    const written = await writeNote(cacheNote, {
      notebookDir,
      attachmentDir,
      outputDir: options.outputDir,
      markdownOnly: false
    });

    archive.notes.push(written);
    archive.totals.notes += 1;
    archive.totals.attachments += written.attachments.length;
    archive.totals.bytes += written.attachments.reduce((sum, item) => sum + item.bytes, 0);

    if (archive.totals.notes % 250 === 0) {
      console.log(`Archived ${archive.totals.notes} cached notes...`);
    }
  }

  archive.totals.notebooks = new Set(archive.notes.map((note) => note.notebook)).size;
  archive.totals.tags = new Set(archive.notes.flatMap((note) => note.tags)).size;
  await writeArchiveIndexes(archive);
  await writeFile(path.join(options.outputDir, "Cache_Archive_README.md"), cacheArchiveReadme(archive), "utf8");
  printSummary(archive);
}

async function findEvernoteCache(cacheRoot) {
  const supportDir = cacheRoot
    ? path.resolve(cacheRoot)
    : path.join(process.env.HOME || "", "Library/Containers/com.evernote.Evernote/Data/Library/Application Support/Evernote");
  const storageDir = path.join(supportDir, "conduit-storage", "https%3A%2F%2Fwww.evernote.com");
  const files = await readdir(storageDir);
  const remoteGraphName = files.find((file) => /^UDB-User\d+\+RemoteGraph\.sql$/.test(file));
  if (!remoteGraphName) throw new Error(`Could not find Evernote RemoteGraph database under ${storageDir}`);

  const userMatch = remoteGraphName.match(/^UDB-(User\d+)\+RemoteGraph\.sql$/);
  const userId = userMatch?.[1] || "";
  const remoteGraphDb = path.join(storageDir, remoteGraphName);
  const resourceRoot = path.join(supportDir, "resource-cache", userId);
  return { supportDir, remoteGraphDb, resourceRoot, userId };
}

function sqliteJson(dbPath, sql) {
  const output = execFileSync("sqlite3", ["-json", dbPath, sql], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024
  }).trim();
  return output ? JSON.parse(output) : [];
}

async function cacheResourcesForNote(noteId, attachments, resourceRoot) {
  const resources = [];
  for (let index = 0; index < attachments.length; index += 1) {
    const attachment = attachments[index];
    const sourcePath = path.join(resourceRoot, noteId, attachment.dataHash);
    try {
      const data = await readFile(sourcePath);
      resources.push({
        index: index + 1,
        mime: attachment.mime || "application/octet-stream",
        data,
        hash: attachment.dataHash,
        fileName: attachment.filename || `attachment-${String(index + 1).padStart(3, "0")}${extensionForMime(attachment.mime || "")}`,
        sourceUrl: ""
      });
    } catch {
      resources.push({
        index: index + 1,
        mime: "text/plain",
        data: Buffer.from(`Attachment was listed in the Evernote cache but the local file was not found: ${sourcePath}\n`, "utf8"),
        hash: attachment.dataHash,
        fileName: `${sanitizeFileName(attachment.filename || attachment.dataHash)}.missing.txt`,
        sourceUrl: ""
      });
    }
  }
  return resources;
}

async function* streamNotes(file) {
  const stream = createReadStream(file, { encoding: "utf8", highWaterMark: 1024 * 1024 });
  let buffer = "";

  for await (const chunk of stream) {
    buffer += chunk;
    let endIndex = buffer.indexOf("</note>");

    while (endIndex !== -1) {
      const noteEnd = endIndex + "</note>".length;
      const before = buffer.slice(0, noteEnd);
      const startIndex = before.indexOf("<note>");
      if (startIndex !== -1) yield before.slice(startIndex);
      buffer = buffer.slice(noteEnd);
      endIndex = buffer.indexOf("</note>");
    }
  }
}

function parseNote(noteXml, context) {
  const title = normalizeWhitespace(xmlDecode(tagText(noteXml, "title") || `Untitled ${context.ordinal}`));
  const created = evernoteDateToIso(tagText(noteXml, "created"));
  const updated = evernoteDateToIso(tagText(noteXml, "updated"));
  const tags = tagTexts(noteXml, "tag").map((tag) => normalizeWhitespace(xmlDecode(tag))).filter(Boolean);
  const rawContent = tagText(noteXml, "content") || "";
  const enml = extractCdata(rawContent) || xmlDecode(rawContent);
  const attributesXml = tagText(noteXml, "note-attributes") || "";
  const attributes = parseAttributes(attributesXml);
  const resources = parseResources(noteXml);

  return {
    title,
    notebook: context.notebookName,
    ordinal: context.ordinal,
    created,
    updated,
    tags,
    enml,
    attributes,
    resources
  };
}

function parseResources(noteXml) {
  const resourceBlocks = noteXml.match(/<resource>[\s\S]*?<\/resource>/g) || [];
  return resourceBlocks.map((resourceXml, index) => {
    const mime = xmlDecode(tagText(resourceXml, "mime") || "application/octet-stream");
    const dataRaw = tagText(resourceXml, "data") || "";
    const base64 = dataRaw.replace(/\s+/g, "");
    const data = Buffer.from(base64, "base64");
    const computedHash = createHash("md5").update(data).digest("hex");
    const attributesXml = tagText(resourceXml, "resource-attributes") || "";
    const fileName = normalizeWhitespace(xmlDecode(tagText(attributesXml, "file-name") || ""));
    const sourceUrl = normalizeWhitespace(xmlDecode(tagText(attributesXml, "source-url") || ""));

    return {
      index: index + 1,
      mime,
      data,
      hash: computedHash,
      fileName,
      sourceUrl
    };
  });
}

function parseAttributes(attributesXml) {
  const keys = [
    "author",
    "source",
    "source-url",
    "source-application",
    "latitude",
    "longitude",
    "altitude",
    "subject-date"
  ];
  const attributes = {};
  for (const key of keys) {
    const value = tagText(attributesXml, key);
    if (value) attributes[key] = normalizeWhitespace(xmlDecode(value));
  }
  return attributes;
}

async function writeNote(note, options) {
  const noteSlug = makeNoteSlug(note);
  const basePath = path.join(options.notebookDir, noteSlug);
  const attachmentBase = path.join(options.attachmentDir, noteSlug);
  const attachments = await writeAttachments(note.resources, attachmentBase, options.outputDir);
  for (const item of attachments) {
    item.pathFromNote = relativePath(options.notebookDir, path.join(options.outputDir, item.path));
  }
  const mediaByHash = new Map(attachments.map((item) => [item.hash, item]));
  const htmlBody = enmlToHtml(note.enml, mediaByHash);
  const markdownBody = enmlToMarkdown(note.enml, mediaByHash);
  const mdPath = `${basePath}.md`;
  const htmlPath = `${basePath}.html`;

  await writeFile(mdPath, noteToMarkdown(note, markdownBody, attachments), "utf8");
  if (!options.markdownOnly) {
    await writeFile(htmlPath, noteToHtml(note, htmlBody, attachments), "utf8");
  }

  return {
    id: noteSlug,
    title: note.title,
    notebook: note.notebook,
    created: note.created,
    updated: note.updated,
    tags: note.tags,
    attributes: note.attributes,
    markdown: relativePath(options.outputDir, mdPath),
    html: options.markdownOnly ? "" : relativePath(options.outputDir, htmlPath),
    attachments
  };
}

async function writeAttachments(resources, attachmentBase, outputDir) {
  if (resources.length === 0) return [];

  await mkdir(attachmentBase, { recursive: true });
  const seenNames = new Map();
  const written = [];

  for (const resource of resources) {
    const fallback = `attachment-${String(resource.index).padStart(3, "0")}${extensionForMime(resource.mime)}`;
    const cleanName = truncateFileName(sanitizeFileName(resource.fileName || fallback), 120);
    const fileName = uniqueName(cleanName, seenNames);
    const fullPath = path.join(attachmentBase, fileName);
    await writeFile(fullPath, resource.data);
    written.push({
      fileName,
      mime: resource.mime,
      hash: resource.hash,
      sourceUrl: resource.sourceUrl,
      bytes: resource.data.byteLength,
      path: relativePath(outputDir, fullPath)
    });
  }

  return written;
}

async function writeArchiveIndexes(archive) {
  const outputDir = archive.outputDir;
  const notes = archive.notes.sort((a, b) => {
    const notebook = a.notebook.localeCompare(b.notebook);
    if (notebook !== 0) return notebook;
    return (a.created || "").localeCompare(b.created || "") || a.title.localeCompare(b.title);
  });

  const manifest = {
    generatedAt: archive.generatedAt,
    inputDir: archive.inputDir,
    totals: archive.totals,
    notes
  };

  await writeFile(path.join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await writeFile(path.join(outputDir, "index.csv"), notesToCsv(notes), "utf8");
  await writeFile(path.join(outputDir, "index.md"), notesToIndexMarkdown(archive, notes), "utf8");
  await writeFile(path.join(outputDir, "Archive_README.md"), archiveReadme(archive), "utf8");
  await writeTagIndexes(outputDir, notes);
}

async function writeTagIndexes(outputDir, notes) {
  const byTag = new Map();
  for (const note of notes) {
    for (const tag of note.tags) {
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(note);
    }
  }

  for (const [tag, taggedNotes] of byTag) {
    const fileName = `${sanitizeFileName(tag) || "untagged"}.md`;
    const lines = [`# ${tag}`, ""];
    for (const note of taggedNotes) {
      lines.push(`- [${escapeMarkdown(note.title)}](${encodeLink(note.markdown)}) - ${note.notebook}`);
    }
    lines.push("");
    await writeFile(path.join(outputDir, "tags", fileName), lines.join("\n"), "utf8");
  }
}

function noteToMarkdown(note, body, attachments) {
  const frontmatter = {
    title: note.title,
    notebook: note.notebook,
    created: note.created,
    updated: note.updated,
    tags: note.tags,
    attachments: attachments.map((item) => item.path),
    ...note.attributes
  };

  return `---\n${yaml(frontmatter)}---\n\n# ${escapeMarkdown(note.title)}\n\n${body.trim()}\n${attachmentListMarkdown(attachments)}`;
}

function noteToHtml(note, body, attachments) {
  const tags = note.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join(" ");
  const attachmentList = attachments.length
    ? `<h2>Attachments</h2><ul>${attachments.map((item) => `<li><a href="${escapeHtml(encodeLink(item.pathFromNote || item.path))}">${escapeHtml(item.fileName)}</a> (${escapeHtml(item.mime)}, ${item.bytes} bytes)</li>`).join("")}</ul>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(note.title)}</title>
  <style>
    body { color: #1f2933; font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 2rem auto; max-width: 860px; padding: 0 1rem; }
    img { height: auto; max-width: 100%; }
    table { border-collapse: collapse; }
    td, th { border: 1px solid #d8dee4; padding: 0.35rem 0.5rem; }
    .meta { color: #5f6b7a; font-size: 0.9rem; margin-bottom: 2rem; }
    .tags span { background: #eef2f7; border-radius: 999px; display: inline-block; margin: 0 0.25rem 0.25rem 0; padding: 0.15rem 0.55rem; }
  </style>
</head>
<body>
  <h1>${escapeHtml(note.title)}</h1>
  <div class="meta">
    <div>Notebook: ${escapeHtml(note.notebook)}</div>
    <div>Created: ${escapeHtml(note.created || "")}</div>
    <div>Updated: ${escapeHtml(note.updated || "")}</div>
    <div class="tags">${tags}</div>
  </div>
  ${body}
  ${attachmentList}
</body>
</html>
`;
}

function notesToCsv(notes) {
  const rows = [["notebook", "title", "created", "updated", "tags", "markdown", "html", "attachment_count"]];
  for (const note of notes) {
    rows.push([
      note.notebook,
      note.title,
      note.created,
      note.updated,
      note.tags.join("; "),
      note.markdown,
      note.html,
      String(note.attachments.length)
    ]);
  }
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

function notesToIndexMarkdown(archive, notes) {
  const lines = [
    "# Evernote Archive Index",
    "",
    `Generated: ${archive.generatedAt}`,
    "",
    `Notes: ${archive.totals.notes}`,
    `Notebooks: ${archive.totals.notebooks}`,
    `Attachments: ${archive.totals.attachments}`,
    `Attachment bytes: ${archive.totals.bytes}`,
    "",
    "## Notebooks",
    ""
  ];

  const byNotebook = new Map();
  for (const note of notes) {
    if (!byNotebook.has(note.notebook)) byNotebook.set(note.notebook, []);
    byNotebook.get(note.notebook).push(note);
  }

  for (const [notebook, notebookNotes] of byNotebook) {
    lines.push(`### ${notebook}`, "");
    for (const note of notebookNotes) {
      const tags = note.tags.length ? ` [${note.tags.join(", ")}]` : "";
      lines.push(`- [${escapeMarkdown(note.title)}](${encodeLink(note.markdown)}) - ${note.created || "unknown date"}${tags}`);
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

function archiveReadme(archive) {
  return `# Evernote Archive

Generated: ${archive.generatedAt}

## Totals

- Notes: ${archive.totals.notes}
- Notebooks: ${archive.totals.notebooks}
- Attachments: ${archive.totals.attachments}
- Tags: ${archive.totals.tags}
- Attachment bytes: ${archive.totals.bytes}

## Files

- \`index.md\`: browsable note index by notebook
- \`index.csv\`: spreadsheet-friendly index
- \`manifest.json\`: machine-readable archive manifest
- \`notebooks/\`: Markdown, HTML, and extracted attachments
- \`tags/\`: tag-based note indexes

## Cancellation Checklist

- Open several recent notes and old notes from different notebooks.
- Confirm important PDFs, images, scans, and audio files open from \`_attachments\`.
- Keep the original \`.enex\` exports with this archive.
- Back up this folder to at least one external or cloud location before canceling Evernote.
`;
}

function cacheArchiveReadme(archive) {
  return `# Evernote Cache Archive

Generated: ${archive.generatedAt}

This archive was created directly from the Evernote desktop app cache at:

\`${archive.inputDir}\`

## Important Limits

- This is not an official Evernote ENEX export.
- Note bodies come from Evernote's local searchable plain-text cache.
- Notebook grouping, titles, dates, tags, and copied attachments are preserved where present locally.
- Use this as an immediate cancellation backup, and keep any official \`.enex\` files you export from Evernote Desktop.

## Totals

- Notes: ${archive.totals.notes}
- Notebooks: ${archive.totals.notebooks}
- Attachments copied: ${archive.totals.attachments}
- Tags: ${archive.totals.tags}
- Attachment bytes: ${archive.totals.bytes}
`;
}

function enmlToHtml(enml, mediaByHash) {
  const body = extractEnNoteBody(enml);
  return body
    .replace(/<en-media\b([^>]*)\/?>/gi, (_match, attrs) => mediaHtml(attrs, mediaByHash))
    .replace(/<en-todo\b([^>]*)\/?>/gi, (_match, attrs) => todoHtml(attrs))
    .replace(/<\/?en-note[^>]*>/gi, "");
}

function enmlToMarkdown(enml, mediaByHash) {
  let html = enmlToHtml(enml, mediaByHash);
  html = html
    .replace(/<input\b(?=[^>]*type="checkbox")(?=[^>]*checked)[^>]*>/gi, "[x] ")
    .replace(/<input\b(?=[^>]*type="checkbox")[^>]*>/gi, "[ ] ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<p\b[^>]*>/gi, "")
    .replace(/<\/div>/gi, "\n")
    .replace(/<div\b[^>]*>/gi, "")
    .replace(/<\/li>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<\/?(ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level, text) => `${"#".repeat(Number(level))} ${stripTags(text).trim()}\n\n`)
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_match, href, text) => `[${stripTags(text).trim() || href}](${href})`)
    .replace(/<img\b[^>]*src="([^"]*)"[^>]*>/gi, (_match, src) => `![](${src})`)
    .replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
    .replace(/<b\b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
    .replace(/<em\b[^>]*>([\s\S]*?)<\/em>/gi, "*$1*")
    .replace(/<i\b[^>]*>([\s\S]*?)<\/i>/gi, "*$1*");

  return htmlDecode(stripUnsafeTags(html))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function mediaHtml(attrs, mediaByHash) {
  const hash = attrValue(attrs, "hash");
  const type = attrValue(attrs, "type");
  const resource = mediaByHash.get(hash);
  if (!resource) return `<span>[missing attachment ${escapeHtml(hash)}]</span>`;
  const href = encodeLink(resource.pathFromNote || resource.path);
  const label = escapeHtml(resource.fileName);
  if (type.startsWith("image/")) return `<img src="${escapeHtml(href)}" alt="${label}">`;
  return `<a href="${escapeHtml(href)}">${label}</a>`;
}

function todoHtml(attrs) {
  const checked = attrValue(attrs, "checked") === "true";
  return `<input type="checkbox" disabled${checked ? " checked" : ""}>`;
}

function extractEnNoteBody(enml) {
  const match = enml.match(/<en-note\b[^>]*>([\s\S]*?)<\/en-note>/i);
  return match ? match[1] : enml;
}

function stripUnsafeTags(html) {
  return html.replace(/<\/?([a-z][a-z0-9:-]*)\b[^>]*>/gi, (match, tag) => {
    const lower = tag.toLowerCase();
    if (HTML_VOID_TAGS.has(lower)) return match;
    return "";
  });
}

function stripTags(html) {
  return html.replace(/<[^>]*>/g, "");
}

function attachmentListMarkdown(attachments) {
  if (attachments.length === 0) return "\n";
  const lines = ["", "## Attachments", ""];
  for (const item of attachments) {
    lines.push(`- [${escapeMarkdown(item.fileName)}](${encodeLink(item.pathFromNote || item.path)}) (${item.mime}, ${item.bytes} bytes)`);
  }
  lines.push("");
  return lines.join("\n");
}

function makeNoteSlug(note) {
  const date = (note.created || note.updated || "undated").slice(0, 10);
  const title = sanitizeFileName(note.title).slice(0, 90) || "untitled";
  return `${date}-${String(note.ordinal).padStart(4, "0")}-${title}`;
}

function cleanNotebookName(name) {
  return sanitizeFileName(name).slice(0, 120) || "Notebook";
}

function sanitizeFileName(name) {
  return normalizeWhitespace(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\.+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateFileName(name, maxLength) {
  if (name.length <= maxLength) return name;
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  const suffix = createHash("sha1").update(name).digest("hex").slice(0, 8);
  const room = Math.max(12, maxLength - ext.length - suffix.length - 1);
  return `${base.slice(0, room)}-${suffix}${ext}`;
}

function uniqueName(name, seen) {
  const key = name.toLowerCase();
  const count = seen.get(key) || 0;
  seen.set(key, count + 1);
  if (count === 0) return name;

  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  return `${base}-${count + 1}${ext}`;
}

function tagText(xml, tag) {
  const match = xml.match(new RegExp(`<${escapeRegExp(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRegExp(tag)}>`, "i"));
  return match ? match[1] : "";
}

function tagTexts(xml, tag) {
  const matches = [...xml.matchAll(new RegExp(`<${escapeRegExp(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRegExp(tag)}>`, "gi"))];
  return matches.map((match) => match[1]);
}

function extractCdata(value) {
  const match = value.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  return match ? match[1] : "";
}

function evernoteDateToIso(value) {
  if (!value) return "";
  const match = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!match) return value;
  const [, year, month, day, hour, minute, second] = match;
  return `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
}

function evernoteMsToIso(value) {
  if (!value) return "";
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return new Date(number).toISOString();
}

function plainTextToEnml(value) {
  const lines = String(value || "").split(/\r?\n/);
  const body = lines.length
    ? lines.map((line) => `<div>${escapeHtml(line) || "<br/>"}</div>`).join("")
    : "<div><br/></div>";
  return `<en-note>${body}</en-note>`;
}

function groupBy(rows, key) {
  const grouped = new Map();
  for (const row of rows) {
    const value = row[key] || "";
    if (!grouped.has(value)) grouped.set(value, []);
    grouped.get(value).push(row);
  }
  return grouped;
}

function extensionForMime(mime) {
  return MIME_EXTENSIONS.get(mime.toLowerCase()) || ".bin";
}

function normalizeWhitespace(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function xmlDecode(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function htmlDecode(value) {
  return xmlDecode(value).replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)));
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeMarkdown(value) {
  return String(value || "").replace(/([\\`*_{}\[\]()#+\-.!|>])/g, "\\$1");
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function attrValue(attrs, name) {
  const match = attrs.match(new RegExp(`${escapeRegExp(name)}=["']([^"']*)["']`, "i"));
  return match ? htmlDecode(match[1]) : "";
}

function encodeLink(value) {
  return String(value || "").split(path.sep).map(encodeURIComponent).join("/");
}

function relativePath(fromDir, toPath) {
  return path.relative(fromDir, toPath).split(path.sep).join("/");
}

function csvCell(value) {
  const text = String(value ?? "");
  if (!/[",\n]/.test(text)) return text;
  return `"${text.replace(/"/g, "\"\"")}"`;
}

function yaml(value, indent = "") {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]\n";
    return value.map((item) => `${indent}- ${yamlScalar(item)}`).join("\n") + "\n";
  }

  return Object.entries(value)
    .filter(([, item]) => item !== undefined && item !== "")
    .map(([key, item]) => {
      if (Array.isArray(item)) {
        if (item.length === 0) return `${key}: []\n`;
        return `${key}:\n${yaml(item, "  ").trimEnd()}`;
      }
      return `${key}: ${yamlScalar(item)}`;
    })
    .join("\n") + "\n";
}

function yamlScalar(value) {
  return JSON.stringify(String(value ?? ""));
}

function printSummary(archive) {
  console.log("");
  console.log("Archive complete.");
  console.log(`Output: ${archive.outputDir}`);
  console.log(`Notes: ${archive.totals.notes}`);
  console.log(`Notebooks: ${archive.totals.notebooks}`);
  console.log(`Attachments: ${archive.totals.attachments}`);
  console.log(`Tags: ${archive.totals.tags}`);
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}

export {
  enmlToMarkdown,
  evernoteDateToIso,
  parseNote,
  sanitizeFileName
};
