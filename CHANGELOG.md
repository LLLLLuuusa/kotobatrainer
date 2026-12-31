# Change Log

All notable changes to the "kotobatrainer" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [0.0.7]

- Show words with a high error rate, split by question direction, so they can be reviewed directly.

## [0.0.6]

- Add a weighted practice mode. Each word has a separate weight per question direction: wrong answers raise it, correct answers lower it, and partial answers leave it unchanged.
- Keep weights attached to words when workbook rows are inserted, moved, edited, or deleted.
- Reload the workbook before starting a new session.

## [0.0.5]

- Add an advanced setting that limits questions to all words, the latest N words, or a numbered range of the vocabulary.
- Rename the “忘了” button to “跳过”.
- On the last question, show a button that jumps straight to the skipped questions.

## [0.0.4]

- Remove the extra hint shown on kana-to-Chinese questions.

## [0.0.3]

- Add a “忘了” button that skips the current word and moves to the next question.
- Ask for Chinese from kana instead of kanji, and accept any vocabulary entry that shares that reading.

## [0.0.2]

- Switch handwriting recognition from local OpenVINO to OCR.space Engine 1.
- Lower the VS Code engine requirement for Cursor compatibility.
- Add an extension publisher id.

## [0.0.1]

- Initial release
