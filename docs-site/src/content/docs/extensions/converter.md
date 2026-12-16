---
title: Converter
description: Transforms PDFs and images into markdown text using a vision LLM.
---

The Converter extension transforms files (PDFs, images) into markdown text using a vision LLM. Workflows use its `convert` step, agents the `convert` shell command, and other callers the HTTP endpoint, which accepts base64-encoded file bytes. Each conversion runs as a job on the `converter:jobs` queue.

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "converter".

## How It Works

1. One or more files are submitted via the HTTP endpoint as base64-encoded bytes
2. The file type is detected from the file's content, not its name, and checked against the [supported file types](#supported-file-types)
3. PDFs are split into page images, HEIC/HEIF photos are decoded, and images are resized to the configured max dimension
4. The image(s) are sent to the vision LLM with OCR instructions
5. The LLM returns extracted text as markdown

## Settings

All settings are configurable in the web UI under **Settings > Extensions > Converter**.

### Image Size

Maximum pixel dimension to resize images to before sending to the vision model. Larger values produce better results but consume more tokens and processing time.

Default: `800`

### Timeout

Maximum time in milliseconds to wait for a conversion to complete before timing out the HTTP request.

Default: `300000` (5 minutes)

## Environment Variable Override

Each setting can also be overridden via environment variable (highest precedence):

| Setting    | Environment Variable                  |
| ---------- | ------------------------------------- |
| Image Size | `EXT_CONVERTER_RESIZE_IMAGE_PX`       |
| Timeout    | `EXT_CONVERTER_CONVERSION_TIMEOUT_MS` |

## Workflow Step: convert

Converts a file from the work directory to markdown, without an agent step in between.

```json5
"read-receipt": {
  "type": "convert",
  "file": "{{trigger.payload.file.path}}",         // path relative to the work directory
  "prompt": "Extract date, vendor and total.",     // optional, replaces the OCR instructions
  "output": "receipts/{{run.id}}.md"               // optional, also saves the markdown
}
```

| Field    | Description                                                                                                                        |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `file`   | Image or PDF, relative to the work directory. Supports `{{template}}` expressions. Files outside the work directory can't be read. |
| `prompt` | Optional instructions replacing the default OCR prompt.                                                                            |
| `output` | Optional path to also write the markdown to. Folders are created as needed.                                                        |

The result is `{ markdown, file, output }`, so later steps use `{{steps.read-receipt.result.markdown}}`. The step fails for missing files and unsupported file types, and when the conversion times out (see the Timeout setting).

## HTTP API

### POST /ext/converter/convert

Accepts JSON. Files are always passed as base64-encoded bytes; the endpoint does not read from the filesystem.

- `data` (required) - Array of base64-encoded file contents. Multiple entries are merged into a single conversion (treated as pages of one document).
- `filenames` (optional) - Display names aligned positionally with `data`, used only for job labels and logs; does not affect the conversion.
- `prompt` (optional) - Custom system prompt overriding the default OCR instructions.

**Response:**

```json
{ "markdown": "# Extracted content..." }
```

**Error responses:**

- `400` - Validation error (e.g. missing `data`)
- `415` - Unsupported file type

## Agent Skill

The extension provides a `converter` skill whose sandbox `convert` command
turns a file into markdown. It takes no subcommands.

```sh
convert [--file <path>]... [--output <path>] [--prompt <text>]
```

- `-f`, `--file <path>` - Path to a file to convert. Repeatable: pass it several times to merge multiple images into a single document (they are treated as pages).
- `-o`, `--output <path>` - Write the markdown to this path instead of stdout.
- `-p`, `--prompt <text>` - Custom system prompt that overrides the default OCR instructions.

When `--file` is omitted, the command reads the file bytes from stdin, so you
can pipe data in. With no `--output`, the markdown is printed to stdout.

## Supported File Types

- **Images:** PNG, JPEG, WebP, GIF, BMP, TIFF, HEIC, HEIF (for example iPhone photos)
- **Documents:** PDF (converted to page images first)

Other files, including other image formats such as AVIF or SVG, are refused
before a conversion starts: the HTTP endpoint answers `415`, the `convert` step
and command fail with `Unsupported file type`.
