import assert from "node:assert/strict";
import test from "node:test";
import {
  enmlToMarkdown,
  evernoteDateToIso,
  parseNote,
  sanitizeFileName
} from "../src/evernote-exit.mjs";

test("converts Evernote timestamps to ISO strings", () => {
  assert.equal(evernoteDateToIso("20240513T201530Z"), "2024-05-13T20:15:30Z");
});

test("sanitizes filenames for archive output", () => {
  assert.equal(sanitizeFileName("A/B: C? *"), "A-B- C- -");
});

test("parses a note with tags and content", () => {
  const xml = `<note>
    <title>Example &amp; Note</title>
    <created>20240513T201530Z</created>
    <updated>20240514T201530Z</updated>
    <tag>taxes</tag>
    <tag>archive</tag>
    <content><![CDATA[<?xml version="1.0" encoding="UTF-8"?><en-note><div>Hello <b>world</b></div></en-note>]]></content>
  </note>`;

  const note = parseNote(xml, { notebookName: "Inbox", ordinal: 1 });

  assert.equal(note.title, "Example & Note");
  assert.deepEqual(note.tags, ["taxes", "archive"]);
  assert.equal(note.notebook, "Inbox");
  assert.match(note.enml, /Hello/);
});

test("converts basic ENML to Markdown", () => {
  const markdown = enmlToMarkdown("<en-note><div>Hello <b>world</b></div><en-todo checked=\"true\"/></en-note>", new Map());
  assert.match(markdown, /Hello \*\*world\*\*/);
  assert.match(markdown, /\[x\]/);
});
