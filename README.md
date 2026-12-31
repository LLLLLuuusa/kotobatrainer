# KotobaTrainer

KotobaTrainer is a Japanese vocabulary practice extension for the VS Code Explorer sidebar. Its colors follow the active VS Code theme.

## Features

- Import a read-only `.xlsx` vocabulary workbook and validate its Japanese, kana, and Chinese columns.
- Practice Chinese-to-Japanese by handwriting on a canvas and Japanese-to-Chinese with text input.
- Recognize handwritten Japanese online through OCR.space Engine 1.
- Grade with a copied prompt for any chat AI or directly through a configured OpenAI-compatible API.
- Review correct, partial, and incorrect results and persist practice history.
- List words with a high error rate, separately for each question direction.
- Hide or show the practice view with the toolbar button or `Ctrl+Alt+H` while the view is focused. Press `Q` inside the view to toggle it.

## Vocabulary

The extension looks for `Japanese_Vocabulary.xlsx` in the current workspace, its parent directory, and beside the extension. Use **KotobaTrainer: Choose Vocabulary** in the view toolbar to select another workbook. The workbook is only read; it is never modified.

The first non-empty worksheet must contain these columns:

| Required header | Meaning |
| --- | --- |
| `日语` | Japanese spelling |
| `假名` | Kana reading |
| `中文意思` | Chinese meaning (`中文含义` and `中文` are also accepted) |

Each populated vocabulary row must contain all three fields. Blank rows are ignored.

## Handwriting Recognition

Chinese-to-Japanese answers are sent as a PNG image to the [OCR.space](https://ocr.space/ocrapi) API using Engine 1 and Japanese language settings. An internet connection is required for each recognition request. The free demo API key is used by default and is subject to OCR.space rate limits.

An empty or low-confidence recognition result requires rewriting on the canvas. There is no keyboard-entry fallback for Chinese-to-Japanese questions.

## AI Agent

Expand **Settings** in the sidebar and fill in:

- Agent name (optional display label)
- OpenAI-compatible base URL, such as `https://api.example.com/v1`
- Model name
- API key (optional for local services that do not require authentication)

The extension sends grading prompts to `<base URL>/chat/completions`. Credentials and the vocabulary path are stored as plain text in `config.json` under VS Code's KotobaTrainer global storage, as this extension is intended for personal use.

## Local Data

The global storage files are:

- `config.json`: selected workbook and Agent configuration
- `progress.json`: the active practice session and answers
- `history.json`: completed question records and grading reasons
- `weights.json`: per-word, per-direction weights used by weighted practice
- `logs/handwriting-diagnostics.jsonl`: OCR diagnostics

## Development

```sh
npm install
npm test
```

Use the **Run Extension** launch configuration to open the Extension Development Host.